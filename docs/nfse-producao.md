# NFS-e em produção

Para o primeiro deploy com emissão obrigatoriamente bloqueada, usar o [roteiro da VM OCI](nfse-primeiro-deploy.md). A unidade `fincore-nfse-locked.service` usa um Compose que sempre fixa o envio em `0`. A etapa de liberação deste guia se aplica a uma implantação posterior, após a aprovação fiscal e a verificação do leiaute vigente.

O FinCore usa o A1 do Lauro para assinar a DPS e autenticar a conexão mTLS do serviço Node.js diretamente na Sefin Nacional. O Supabase mantém a sessão, o A1 cifrado, os rascunhos e o histórico. A Edge Function encaminha a sessão ao serviço próprio, que verifica o usuário e as permissões novamente. O navegador recebe o XML autorizado e pode gerar o Espelho em PDF para impressão. O DANFSe no leiaute oficial pode ser obtido pela Consulta Pública ou pelo Portal do Contribuinte. [APIs oficiais por ambiente](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao/apis-prod-restrita-e-producao) · [Histórico oficial do DANFSe](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/atualizacoes-e-implantacoes)

## Confirmar com o responsável fiscal

- Confirmar ME/EPP do Simples, apuração integral, regime especial, percentual a informar em tributos estimados e existência de opção ou obrigação de preencher IBS/CBS. O fluxo atual cobre nota normal de serviço nacional, com tomador igual ao destinatário e sem retenções federais.
- Confirmar serviço e incidência para a primeira operação. O XML de uma nota existente do Lauro retornou código nacional **17.01.01**, municipal **021**, NBS **1.1401.11.00** e ISS sem retenção. A API de produção retornou parâmetros para **021**. A alíquota municipal retornada não é o percentual do Simples nem deve ser aplicada automaticamente à próxima nota.
- Confirmar local da prestação, município de incidência, competência, tomador, valor e retenções da primeira nota. O fluxo atual exige incidência revisada no município do emissor. Se uma operação fugir ao perfil aprovado, revisar a implementação e a configuração antes do preparo.
- Confirmar série própria e primeiro número disponível, considerando outros emissores usados pelo Lauro. A série de homologação é 00001. O portal web tem sua própria série, e a série de produção da integração deve ser informada na aprovação. Novas reservas são atômicas e nunca retrocedem o contador da série.

A Sefin de produção retornou o XML autorizado de uma nota anterior do Lauro usando o A1 em consulta mTLS. O CNC confirmou ausência de registro complementar em Santos nessa consulta. A inscrição permanece cadastrada e a decisão de incluí-la no XML é refeita por ambiente e competência. Santos retornou `aderenteEmissorNacional=0` para a regra municipal geral. Para ME/EPP do Simples e competências a partir de 01/11/2026, vale a rota nacional prevista na Resolução CGSN 191/2026, independentemente do emissor próprio do município. [Orientação oficial sobre competência](https://www.gov.br/nfse/pt-br/noticias/nfs-e-informa-diretrizes-sobre-a-obrigatoriedade-da-emissao-da-nfs-e-nacional-para-optantes-do-simples-nacional)

## Publicar o serviço próprio na nuvem

1. Usar uma VM Linux com Docker e Compose v2. A opção inicial sem contratação de gateway é uma VM Oracle OCI Always Free na região principal, se houver capacidade, com 1 OCPU e 2 GB de RAM dentro das cotas disponíveis. Instâncias ociosas podem ser recolhidas. Reservar ou reassociar um IP estável conforme os recursos da conta e apontar DNS (por exemplo, `fiscal.seudominio.com.br`). Liberar TCP 80/443 e restringir SSH aos administradores. Confirmar sincronização NTP com `timedatectl status`. [Cotas e regras do Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
2. Criar um segredo cifrado para o serviço. Na OCI, usar Secret Management com chave de software e uma *instance principal* com leitura apenas do segredo necessário. O conteúdo é um arquivo de configuração Node com `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NFSE_CERTIFICATE_KEYS` e `NFSE_ICP_ROOTS_PEM_B64`. Usar as mesmas chaves da custódia existente. O material do A1 permanece cifrado no Supabase e é aberto em memória durante a operação. A senha e o arquivo PFX são usados no cadastro do A1. Guardar as chaves de recuperação no gestor de segredos. [OCI Secret Management](https://www.oracle.com/security/cloud-security/secrets/)
3. Na VM, gravar o segredo somente em `/run/fincore-nfse/fiscal.env` (memória volátil), com diretório `0700` de root e arquivo `0400` legível pelo UID 1000 do container. Fazer a recuperação do segredo antes de iniciar o Compose, inclusive no boot. Em OCI, o comando pode ser executado em um serviço de inicialização como root com Bash e `set -euo pipefail`, sem imprimir a saída:

   ```sh
   install -d -m 0700 /run/fincore-nfse
   umask 077
   oci secrets secret-bundle get --auth instance_principal \
     --secret-id "$FINCORE_FISCAL_SECRET_OCID" \
     --query 'data."secret-bundle-content".content' --raw-output \
     | base64 -d > /run/fincore-nfse/fiscal.env
   test -s /run/fincore-nfse/fiscal.env
   chown 1000:1000 /run/fincore-nfse/fiscal.env
   chmod 0400 /run/fincore-nfse/fiscal.env
   ```

   [Referência do comando OCI](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/secrets/secret-bundle/get.html)

4. Aplicar a migration `20261201120000_nfse_production.sql` no Supabase depois de verificar o histórico de migrations e o backup. A migration mantém os registros antigos em homologação, cria a tabela privada de aprovação vazia e mantém as RPCs de homologação compatíveis com os parâmetros anteriores. Na VM, fazer checkout da revisão validada. Criar `/etc/fincore-nfse/deploy.env` com o hostname, a origem do FinCore e emissão bloqueada:

   ```dotenv
   FISCAL_HOST=fiscal.seudominio.com.br
   NFSE_ALLOWED_ORIGINS=https://ragcodebr.github.io
   NFSE_ENVIRONMENT=1
   NFSE_PRODUCTION_LAYOUT=nt004
   NFSE_ENABLE_PRODUCTION=0
   ```

   Selecionar o leiaute vigente. `nt004` usa o pacote oficial de produção de 09/02/2026. `nt009` usa os XSD de 24/11/2026 publicados para testes. Antes de habilitar `nt009` em produção, comparar com o pacote definitivo e conferir especialmente o formato das chaves de acesso, que tem alteração anunciada. A implantação de três releases está prevista para 07/12/2026, com outra prevista para 24/12/2026. A implementação atual valida chaves numéricas de 50 posições e o perfil de operação descrito acima. [Documentação de produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/documentacao-atual) · [Cronograma oficial](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009)

   ```sh
   docker compose --env-file /etc/fincore-nfse/deploy.env -f server/nfse/compose.yml up -d --build
   curl --fail https://fiscal.seudominio.com.br/health
   ```

   O Compose publica HTTPS pelo Caddy e mantém o Node na rede interna dos containers. Configurar monitoramento do HTTPS, do estado dos containers e do vencimento do A1. Simular reinício da VM para validar recuperação do segredo e do serviço.
5. Publicar primeiro o frontend compatível e configurar `NFSE_NODE_SERVICE_URL=https://fiscal.seudominio.com.br/nfse-fiscal` nos secrets do Supabase. A função fiscal existente já aceita essa configuração. Validar o carregamento autenticado no FinCore a partir de outro computador e executar **Testar conexão**. Deve ser possível consultar produção com o A1, mas o preparo e o envio devem estar bloqueados neste ponto. Usar `NFSE_ENVIRONMENT=2` para uma instância de homologação. A instalação publicada seleciona um ambiente por vez.

## Liberar e emitir a primeira nota

Salvar a configuração revisada no FinCore. O administrador do banco registra a aprovação em `nfse_private.production_approval` com o CNPJ do Lauro, a revisão atual de `nfse_private.fiscal_settings`, o leiaute verificado, série, primeiro número, referência da aprovação fiscal, validade e `enabled=true`. A validade deve respeitar a próxima mudança de leiaute ou perfil fiscal a revisar. Mudanças no cadastro invalidam a aprovação anterior. A tabela não é gravável pelo navegador nem pela credencial de serviço usada pelo aplicativo.

Exemplo para executar via `psql` com papel de administrador. Fornecer os parâmetros com `-v` usando os valores efetivamente aprovados. O retorno deve mostrar uma linha.

```sql
insert into nfse_private.production_approval
  (issuer_cnpj, config_revision, layout, series, first_number, review_reference, valid_until, enabled)
select issuer_cnpj, revision, :'layout', :'series'::integer, :'first_number'::bigint,
       :'review_reference', :'valid_until'::timestamptz, true
from nfse_private.fiscal_settings
where issuer_cnpj = '60371448000143'
  and revision = :'config_revision'::bigint
  and payload->>'setupReviewed' = 'true'
on conflict (issuer_cnpj) do update
set config_revision = excluded.config_revision,
    layout = excluded.layout,
    series = excluded.series,
    first_number = excluded.first_number,
    review_reference = excluded.review_reference,
    valid_until = excluded.valid_until,
    approved_at = excluded.approved_at,
    enabled = excluded.enabled
returning config_revision, layout, series, first_number, valid_until;
```

Após a revisão, mudar `NFSE_ENABLE_PRODUCTION` para `1` e recriar o container Node. Criar um rascunho novo em **Produção**, preparar a DPS e conferir o XML, a série, o horário de Brasília, os dados do cliente, os códigos e as retenções. A DPS tem margem de cinco segundos no horário de emissão quando a margem cabe no mesmo dia fiscal. O envio é uma ação separada que exige confirmação explícita de um Master. Quando autorizada, conferir o XML e abrir o Espelho em PDF no histórico. Recuperar o DANFSe no portal oficial quando necessário.

Em caso de timeout ou rejeição, usar **Consultar resultado** antes de tentar novamente. Se houver autorização, o serviço busca e confere o XML da DPS correspondente. Se a consulta confirmar ausência após um timeout, o Master pode liberar a **mesma DPS e o mesmo XML** para nova revisão. Em caso de rejeição declarada, a edição só é liberada depois que a consulta confirmar que não existe NFS-e. Um retorno inconclusivo mantém a emissão pendente. O Node consulta a DPS também imediatamente antes de um novo envio. Para suspender a emissão, desativar a aprovação ou iniciar o Node com `NFSE_ENABLE_PRODUCTION=0`, mantendo o ambiente de produção acessível para consultar pendências e baixar notas autorizadas.
