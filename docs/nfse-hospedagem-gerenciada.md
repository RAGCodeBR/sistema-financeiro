# Hospedagem gerenciada do serviço fiscal do FinCore

O site continua em GitHub Pages no endereço atual e chama a função `nfse-fiscal` do próprio projeto Supabase. A função encaminha para um serviço Node exclusivo do FinCore. Esse serviço usa o A1 cifrado já cadastrado no Supabase para consultar a Sefin diretamente com mTLS. O Render fornece o HTTPS para o backend em `fincore-nfse.onrender.com`. Usar um workspace exclusivo do FinCore. [Serviços web no Render](https://render.com/docs/web-services)

## Publicação com envio bloqueado

1. Publicar a revisão validada no repositório `RAGCodeBR/sistema-financeiro` e aplicar somente a migração `20261201120000_nfse_production.sql` no projeto `tzpoveyjetfobzeeybqu`. Confirmar que a tabela privada de aprovação está vazia. A função Edge mantém a tela disponível até a conexão do backend.
2. Autorizar o Render CLI na conta que administrará o workspace exclusivo do FinCore. O serviço usa Node.js nativo no plano Free. O [Blueprint render.yaml](../render.yaml) é uma alternativa para recriar a configuração. A revisão usa [locked.ts](../server/nfse/locked.ts), que força consultas em produção e bloqueia emissão mesmo diante de uma variável de ambiente incorreta. [Autorização do Render CLI](https://render.com/docs/cli)
3. Configurar `SUPABASE_SERVICE_ROLE_KEY`, `NFSE_CERTIFICATE_KEYS` e `NFSE_ICP_ROOTS_PEM_B64` diretamente nos segredos do serviço fiscal. A implantação via CLI usa um arquivo secreto com `NFSE_SECRETS_FILE=/etc/secrets/fiscal.env`. Reutilizar apenas valores da custódia do FinCore. A chave privada do A1 é aberta em memória durante as operações. [Arquivos secretos no Render](https://render.com/docs/configure-environment-variables#secret-files)
4. Verificar o endpoint HTTPS atribuído pelo provedor. `GET /health` deve responder `environment: 1`, `productionArmed: false` e `authConfigured: true`. O endpoint fiscal sem sessão deve retornar 401 com a origem do site. Depois, configurar `NFSE_NODE_SERVICE_URL` no Supabase com o endereço HTTPS do serviço seguido de `/nfse-fiscal`.
5. Abrir o FinCore em outro computador como Master. Confirmar **Envio bloqueado** e executar **Testar conexão**. Conferir que o teste de consulta não cria DPS. O histórico preserva a separação dos ambientes e a recuperação de XML e Espelho em PDF onde houver uma autorização registrada. Se o backend gerenciado falhar, remover o secret de roteamento do Supabase para retornar à função sem transmissão.

Durante a checagem da implantação, o argumento `--check-national` no comando de início da revisão bloqueada verifica o A1, a revogação e a consulta da DPS por mTLS. O evento `fiscal_connection_check` registra apenas o resultado técnico e o status. O teste não reserva numeração nem cria registros fiscais.

O plano Free pode levar cerca de um minuto para voltar após 15 minutos ocioso. Conferir estabilidade e limites do workspace antes de liberar a emissão real. [Limites do plano Free](https://render.com/docs/free)

## Antes da primeira nota real

O contador deve confirmar se a operação usa `17.01.01`, código municipal `021` e NBS `1.1401.11.00`, além do município de incidência do ISS, retenções, tratamento de IBS/CBS e os dados da operação. A empresa deve confirmar a série exclusiva da integração e o primeiro número disponível. Conferir o leiaute e o formato da chave efetivamente em produção na data de liberação. Depois da revisão, publicar a revisão de emissão e registrar a aprovação da configuração no banco. O guia de [produção](nfse-producao.md) descreve essa etapa.
