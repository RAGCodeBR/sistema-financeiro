# Primeiro deploy do NFS-e com emissão bloqueada

O caminho gerenciado está documentado em [Publicação gerenciada do FinCore](nfse-hospedagem-gerenciada.md). O roteiro de VM abaixo é uma alternativa para uma VM já disponível.

O alvo deste roteiro é uma VM OCI com Ubuntu 24.04, Docker, Caddy e um hostname HTTPS próprio. O FinCore consulta a Sefin Nacional em produção usando o A1 existente. O Compose fixa `NFSE_ENVIRONMENT=1` e `NFSE_ENABLE_PRODUCTION=0` para este deploy. A aprovação fiscal permanece vazia no banco. Consultas, histórico e arquivos de notas já autorizadas seguem os controles do ambiente selecionado.

## 1. Criar a VM e apontar o DNS

1. Provisionar a VM Ubuntu 24.04 na conta OCI da empresa. Se usar Always Free, conferir a capacidade e a elegibilidade da VM, do disco e do IP na região principal. A VM deve ter IP público estável, sub-rede pública e rota para o Internet Gateway. [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
2. Na OCI e no firewall da VM, permitir TCP 80 e 443 da internet. Permitir SSH na porta 22 apenas pelo IP autorizado e com autenticação por chave. Manter 8789 na rede interna dos containers. Permitir saídas para DNS, sincronização de hora e HTTPS, e o acesso às URLs das listas de revogação do A1. As consultas de revogação podem precisar de saída HTTP.
3. Criar um registro DNS **A**, como `fiscal.seudominio.com.br → IP público da VM`. Usar DNS direto durante a instalação. Configurar AAAA somente se a VM estiver acessível por IPv6. O Caddy usará o hostname para emitir e renovar o certificado HTTPS público. [HTTPS automático do Caddy](https://caddyserver.com/docs/automatic-https)
4. Na VM, instalar Git, o OCI CLI e o Docker Engine com o plugin Compose. Instalar e habilitar o Docker usando o repositório oficial. Os comandos abaixo preparam o restante. [Instalação do Docker no Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [Instalação do OCI CLI](https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/cliinstall.htm)

   ```sh
   sudo apt-get update
   sudo apt-get install -y git curl ca-certificates python3-venv
   sudo python3 -m venv /opt/fincore-oci
   sudo /opt/fincore-oci/bin/pip install oci-cli
   sudo /opt/fincore-oci/bin/oci --version
   sudo systemctl enable --now docker
   sudo docker compose version
   timedatectl status
   ```

   Confirmar relógio sincronizado e acesso por SSH. O FQDN deverá resolver para o IP da VM antes de habilitar a rota no FinCore.

## 2. Cadastrar o segredo cifrado

Na OCI, criar um segredo em **Secret Management** com chave de software. Inserir os quatro valores abaixo em formato de variáveis de ambiente, um por linha. Configurar os valores reais diretamente no gestor de segredos.

| Variável no segredo OCI | Origem |
| --- | --- |
| `SUPABASE_URL` | `https://tzpoveyjetfobzeeybqu.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Credencial de servidor do projeto. O nome da variável é o que o backend espera. |
| `NFSE_CERTIFICATE_KEYS` | JSON com as chaves da custódia atual. Usar o mesmo conjunto e IDs de chaves que abrem o envelope já armazenado no Supabase. |
| `NFSE_ICP_ROOTS_PEM_B64` | Conjunto atual de raízes ICP-Brasil no formato Base64. |

Criar um *dynamic group* que contenha apenas a VM, com regra `instance.id = '<OCID da instância>'`. Conceder à VM acesso de leitura apenas ao *secret bundle* criado. Qualificar o grupo com o domínio de identidade conforme a configuração da conta OCI. [Dynamic Groups da OCI](https://docs.oracle.com/en-us/iaas/Content/Identity/Tasks/managingdynamicgroups.htm) · [Exemplo oficial de autorização para um segredo](https://docs.oracle.com/en-us/iaas/Content/internet-of-things/node-red.htm)

```text
Allow dynamic-group fincore-nfse-vm to read secret-bundles in compartment NOME_COMPARTIMENTO where target.secret.id = 'OCID_DO_SEGREDO'
```

Anotar o OCID do **segredo**, que começa com `ocid1.vaultsecret.`. O serviço usa a identidade da VM no boot, recupera os valores cifrados pelo provedor e monta o arquivo aberto somente em `/run/fincore-nfse`. O arquivo fica em memória volátil, com acesso de leitura pelo UID do Node. O PFX e a senha do A1 ficam fora dessa instalação. [Comando de recuperação do segredo OCI](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/secrets/secret-bundle/get.html)

## 3. Subir a revisão validada

Usar o SHA da revisão fiscal publicada quando ele estiver disponível. Na VM nova, fazer a instalação com o diretório de código pertencente a root, pois o systemd carrega o script de bootstrap desse diretório.

```sh
sudo git clone https://github.com/RAGCodeBR/sistema-financeiro.git /opt/fincore
sudo git -C /opt/fincore checkout --detach SHA_DA_REVISAO_PUBLICADA
sudo install -d -m 0700 /etc/fincore-nfse
sudo test -e /etc/fincore-nfse/deploy.env || sudo install -m 0600 /dev/null /etc/fincore-nfse/deploy.env
sudoedit /etc/fincore-nfse/deploy.env
```

Conteúdo de `/etc/fincore-nfse/deploy.env` na **primeira instalação**. Substituir o hostname e o OCID pelos do projeto.

```dotenv
FISCAL_HOST=fiscal.seudominio.com.br
FINCORE_FISCAL_SECRET_OCID=ocid1.vaultsecret.EXEMPLO
NFSE_ALLOWED_ORIGINS=https://ragcodebr.github.io
NFSE_ENVIRONMENT=1
NFSE_ENABLE_PRODUCTION=0
NFSE_PRODUCTION_LAYOUT=nt004
```

`nt004` carrega o XSD já incluído no serviço para esta etapa. O teste de conexão usa consultas e independe da assinatura de uma DPS. A escolha do leiaute para emissão será confirmada depois de verificar o pacote efetivamente publicado e aplicado na data da transição. [Cronograma da NT 009](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009)

```sh
cd /opt/fincore
sudo docker compose --project-name fincore-nfse \
  --env-file /etc/fincore-nfse/deploy.env \
  -f server/nfse/compose.yml -f server/nfse/compose.locked.yml build fiscal
sudo install -m 0644 server/nfse/deploy/fincore-nfse-locked.service \
  /etc/systemd/system/fincore-nfse-locked.service
sudo systemctl daemon-reload
sudo systemctl enable --now fincore-nfse-locked.service
sudo systemctl status fincore-nfse-locked.service --no-pager
```

O serviço recupera o segredo novamente a cada boot e reinício da unidade. O Node escuta apenas na rede dos containers e o Caddy publica 80/443. Se o serviço falhar, conferir `sudo journalctl -u fincore-nfse-locked.service -n 40 --no-pager` e o estado do Compose sem imprimir o arquivo de segredos.

## 4. Publicar a aplicação e conectar o Supabase

Esta etapa é feita na estação de administração do projeto Supabase **tzpoveyjetfobzeeybqu**.

1. Conferir o backup disponível. Em consulta ao histórico, as migrações fiscais anteriores `20261112160000`, `20261113180000` e `20261113210000` já constavam no projeto. Aplicar somente `20261201120000_nfse_production.sql`, uma vez. Pelo SQL Editor, colar o arquivo entre `begin;` e o trecho abaixo na mesma execução para registrar a migração e atualizar o cache da API. [SQL Editor do Supabase](https://supabase.com/docs/guides/database/overview)

   ```sql
   insert into supabase_migrations.schema_migrations (version, name)
   values ('20261201120000', 'nfse_production');
   notify pgrst, 'reload schema';
   commit;
   ```

   Verificar o resultado sem expor documentos ou certificados:

   ```sql
   select environment, count(*) as registros
   from nfse_private.fiscal_emissions
   group by environment
   order by environment;

   select count(*) as aprovacoes_producao
   from nfse_private.production_approval;
   ```

   Esperado para a primeira instalação: as emissões preexistentes aparecem apenas no ambiente `2`, e `aprovacoes_producao` retorna `0`.
2. Publicar no GitHub Pages a revisão compatível com ambiente `1`. Conferir a conclusão do workflow **Deploy GitHub Pages** antes de alterar o endpoint. A Edge Function `nfse-fiscal` já lê o endereço da VM por configuração.
3. Depois de validar o HTTPS e o bloqueio da VM no passo 5, criar **somente** o secret `NFSE_NODE_SERVICE_URL` em **Supabase → Edge Functions → Secrets** com o valor `https://fiscal.seudominio.com.br/nfse-fiscal`. Manter os segredos atuais do A1 no Supabase. A função lê o novo endereço sem redeploy. [Segredos de Edge Functions](https://supabase.com/docs/guides/functions/secrets)

## 5. Validar de outra rede

Antes de ligar o FinCore à VM, abrir um terminal de outro computador, de preferência em outra rede. Substituir o hostname pelos dados do DNS. Esperar HTTP 200 e JSON com `environment: 1`, `productionArmed: false` e `authConfigured: true` no health. A chamada fiscal sem sessão, com origem do FinCore, deve retornar HTTP 401.

```sh
curl --fail --show-error https://fiscal.seudominio.com.br/health
curl -i -H 'Origin: https://ragcodebr.github.io' \
  https://fiscal.seudominio.com.br/nfse-fiscal
```

Após configurar o secret do Supabase, entrar no FinCore nesse segundo computador com a conta Master e abrir **NFS-e**. Conferir **Produção**, **Envio bloqueado** e **Preparar DPS** desabilitado. Executar **Testar conexão** e confirmar **Conexão nacional verificada**. A operação consulta o CNC, a Sefin e os parâmetros municipais com o A1, sem reservar ou transmitir uma DPS.

Consultar novamente a contagem por ambiente e confirmar que a conexão não criou registros de emissão. Conferir XML e **Espelho em PDF** nos registros já autorizados do ambiente correspondente. A tela da VM aponta para produção neste deploy, e o histórico de homologação fica disponível no endpoint de homologação quando ele é selecionado. Com o histórico de produção vazio, validar a exportação no ambiente de testes ou com dados simulados. A nota real anterior do Lauro continua disponível para consulta e DANFSe no portal oficial. [Consulta Pública da NFS-e](https://www.nfse.gov.br/consultapublica)

Ao final, reiniciar a VM e repetir o health e o teste de conexão. Se houver falha de integração, remover `NFSE_NODE_SERVICE_URL` para voltar ao funcionamento anterior do FinCore no Supabase. Os registros dos dois ambientes permanecem no banco.

O bloqueio continua até o contador confirmar os códigos **17.01.01**, **021**, **1.1401.11.00**, a incidência e retenções de ISS, IBS/CBS, série e primeiro número. Depois também será necessário conferir o leiaute vigente. O tratamento de timeout e rejeição continua documentado no [guia de produção](nfse-producao.md).
