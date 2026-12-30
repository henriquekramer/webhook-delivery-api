# Desenho — Webhook Delivery API

Serviço que recebe eventos de um sistema e os entrega por HTTP às URLs cadastradas, com novas tentativas quando o destino falha e histórico de cada entrega.

**Exemplo:** uma loja envia `order.paid` uma vez. O serviço avisa o estoque, a nota fiscal e a transportadora, e insiste com quem estiver fora do ar.

## Escopo

**Núcleo (fases 0 a 4):** aplicações com API key, destinos, eventos, entregas assinadas, novas tentativas, reenvio manual e histórico.
**Depois (fases 5 a 7):** proteção, observabilidade e deploy na AWS. O projeto está completo sem eles.

**Fora do escopo:** front-end, contas de pessoas e login, ordem garantida entre eventos, transformação do conteúdo, vários workers em regiões diferentes.

**O que evitar:** camadas e abstrações além do que o domínio pede.

## Abordagens consideradas

A questão central é como a entrega passa do banco para a fila. São dois sistemas, e a API pode cair entre gravar em um e no outro.

| Abordagem | Ganha | Perde |
| --- | --- | --- |
| **1. Grava no PostgreSQL, põe na fila do Redis, e uma varredura recupera o que ficou de fora** (escolhida) | Entrega sai na hora; se a API ou o Redis cair no meio, nada se perde | Uma tarefa periódica a mais |
| 2. Fila dentro do próprio PostgreSQL | Um sistema só, gravação e fila na mesma transação | Dispensa o Redis; cada worker consulta o banco o tempo todo |
| 3. Só o Redis | Menos código | Sem histórico confiável; perder o Redis é perder entregas |

Na 1, o **PostgreSQL é a fonte da verdade** e o Redis só organiza o trabalho: a fila pode ser refeita a partir do banco.

## Stack

Node 24 · TypeScript sem build · Fastify 5 · Zod · Prisma 7 · PostgreSQL 18 · Redis · BullMQ · Vitest + Testcontainers · Pino · OpenTelemetry · Docker · GitHub Actions · AWS.

- **Prisma 7, não o 8:** o 8 saiu em 22/12/2026 e mudou o fluxo de schema e migrations. O 7 recebe correções até junho de 2028. As versões ficam fixas em `prisma@7` e `@prisma/client@7`.
- **Sem build:** o Node 24 executa `.ts` direto, inclusive o cliente gerado pelo Prisma. Só sintaxe apagável.
- **Testes com PostgreSQL e Redis reais**, criados pelo Testcontainers e apagados no fim. Nunca usam o banco de desenvolvimento.
- Código e rotas em inglês; mensagens de erro e documentação em português.

## Processos e pastas

São dois programas no mesmo repositório. Se o worker parar, a API continua recebendo eventos.

```
src/server.ts          sobe a API
src/worker.ts          sobe o worker, sem rotas
src/startup.ts         início comum aos dois: configuração, log e banco
src/app.ts             monta o Fastify, sem listen
src/env.ts             variáveis de ambiente validadas
src/db.ts              cliente do Prisma
src/redis.ts           conexão dos contadores, que não espera o Redis voltar
src/errors/            formato único de erro
src/auth/              API key e limite de requisições
src/endpoints/         destinos, endereços recusados e cifra dos segredos
src/events/            recebe eventos e cria entregas
src/deliveries/        fila, envio, limite por destino, assinatura, varredura e histórico
scripts/create-app.ts  cria uma aplicação e mostra a chave
scripts/encrypt-secrets.ts  cifra os segredos gravados antes da cifra
scripts/receiver.ts    destino de teste, que confere a assinatura
```

## Dados

```
applications ──1:N── endpoints
applications ──1:N── events ──1:N── deliveries ──1:N── delivery_attempts
                     endpoints ──1:N── deliveries
```

| Tabela | Campos |
| --- | --- |
| `applications` | `id`, `name`, `api_key_hash` (único), `created_at` |
| `endpoints` | `id`, `application_id`, `url`, `event_types` (lista), `secret` (cifrado), `active`, `created_at` |
| `events` | `id`, `application_id`, `type`, `data` (JSON), `idempotency_key` (opcional), `created_at` |
| `deliveries` | `id`, `event_id`, `endpoint_id`, `status` (`pending`, `delivered`, `failed`), `next_attempt_at`, `cycle_attempts`, `created_at`, `finished_at` |
| `delivery_attempts` | `id`, `delivery_id`, `number`, `response_status`, `error`, `duration_ms`, `attempted_at` |

- Únicos: `(application_id, idempotency_key)` em `events`; `(event_id, endpoint_id)` em `deliveries`; `(delivery_id, number)` em `delivery_attempts`.
- `pending` quer dizer que a entrega ainda vai ser tentada. `next_attempt_at` diz quando e fica nulo no fim. `cycle_attempts` conta as tentativas desde a criação ou o último reenvio; o total é o do histórico.
- Os ids são UUID v7, que seguem a ordem de criação. A lista de entregas usa isso para paginar por cursor.

## Rotas

| Método e rota | O que faz |
| --- | --- |
| `POST /endpoints` | Cadastra um destino; devolve o segredo da assinatura só nesta resposta |
| `GET /endpoints`, `GET /endpoints/:id` | Lista e detalha |
| `PATCH /endpoints/:id` | Edita URL e tipos; ativa ou desativa |
| `POST /events` | Recebe um evento; responde 202 |
| `GET /events/:id` | Evento com a situação de cada entrega |
| `GET /deliveries` | Lista com filtros `status` e `endpointId`, paginada |
| `GET /deliveries/:id` | Entrega com todas as tentativas |
| `POST /deliveries/:id/retry` | Reenvia uma entrega que falhou |
| `GET /health`, `GET /docs` | Saúde da API; Swagger. São as únicas sem API key |

Não há rota para criar aplicação: isso é feito por `scripts/create-app.ts`, por quem opera o serviço.

## Regras

1. **API key:** vai em `Authorization: Bearer <chave>`. É aleatória, aparece uma vez e fica no banco só como hash SHA-256.
2. **Isolamento:** toda busca filtra pela aplicação da chave. Recurso de outra aplicação responde 404.
3. **Evento:** gravado com as entregas em uma transação, uma por destino ativo que escuta aquele tipo. Sem destino, o evento é aceito e não gera entrega.
4. **Evento repetido:** com o mesmo `Idempotency-Key`, a API devolve o evento original e não entrega de novo. A mesma chave com outro conteúdo responde 409.
5. **Entrega:** `POST` com o evento em JSON. Qualquer 2xx é sucesso. Outro status, erro de rede ou mais de 10 segundos é falha. Redirecionamento não é seguido.
6. **Assinatura:** cabeçalhos `webhook-id`, `webhook-timestamp` e `webhook-signature`, no padrão Standard Webhooks (HMAC-SHA256).
7. **Tentativas:** cinco no total, com esperas de 1 min, 5 min, 30 min e 2 h. Depois disso, `failed`. Toda falha é tentada de novo, inclusive 4xx: um 404 pode ser só um deploy do destino em andamento. O banco guarda o horário da próxima tentativa, e o Redis só acorda o worker na hora.
8. **Pelo menos uma vez:** se o worker cair após o envio e antes de gravar o resultado, o destino recebe de novo. O `webhook-id` é igual em todas as tentativas, para ele reconhecer a repetição.
9. **Reenvio manual:** só de entrega `failed`; nos outros casos, 409. Começa um novo ciclo, e a numeração das tentativas continua.
10. **Destino desativado:** não recebe eventos novos. Entregas pendentes para ele terminam como `failed` na próxima tentativa, sem envio, com o motivo `ENDPOINT_DISABLED` no histórico.
11. **Varredura:** a cada minuto, o worker devolve à fila as entregas `pending` atrasadas há mais de 1 minuto. As que já estão nela não são duplicadas. Usa um temporizador do Node, e não um job repetido, que se perderia junto com o Redis.
12. **Erros:** formato único `{ error: { code, message, details } }`.
13. **Logs:** nunca trazem chave, segredo ou conteúdo do evento.
14. **Endereços internos:** um destino não pode levar à rede interna (SSRF). O cadastro recusa os casos evidentes, e o envio confere o IP na consulta ao DNS, porque um domínio pode mudar de endereço depois do cadastro. A conexão usa o mesmo IP conferido. O bloqueio conta como falha, com o motivo `BLOCKED_ADDRESS`.
15. **Segredos:** cifrados com AES-256-GCM, no formato `v1.<iv>.<tag>.<texto>`. A chave vem de `SECRETS_KEY` e nunca vai para o banco. Falha ao decifrar é erro do serviço, e não do destino: não gasta tentativa.
16. **Limite de requisições:** 600 por minuto por aplicação. Acima disso, 429 com `Retry-After`. `/health` e `/docs` não contam.
17. **Limite de envios:** 10 por segundo por destino. O que passa disso é adiado para um dos segundos seguintes, sem gastar tentativa nem mudar `next_attempt_at`. O contador é próprio porque a versão gratuita do BullMQ limita só a fila inteira, e um destino cheio atrasaria os outros.
18. **Redis fora do ar:** os dois limites deixam de valer. Atender sem limite é melhor do que não atender.

**Limitações aceitas:**

- A ordem de chegada dos eventos não é garantida.
- Os limites contam em janelas fixas: um minuto a partir da primeira requisição, e cada segundo do relógio. Na virada de uma para outra, pode passar até o dobro em pouco tempo.
- Trocar a `SECRETS_KEY` invalida os segredos já gravados. Ainda não há como trocá-la sem cadastrar os destinos de novo.
- Quem não tem API key não é limitado. Isso fica para a fase 7, na borda da AWS.
- Eventos e histórico não são apagados com o tempo.

## Fases

Uma branch e um PR por fase. Cada uma começa com uma spec curta em `docs/specs/NN-slug.md`, aprovada antes do código.

| Fase | Entrega | Principais peças |
| --- | --- | --- |
| 0. Setup | Fastify com `/health`, configuração validada, PostgreSQL local | Instância e plugins do Fastify, `inject()` |
| 1. Fundação | Prisma, validação, formato de erro, Swagger, CI | Schema e migrations, type provider do Zod, Testcontainers |
| 2. Destinos | API key e cadastro de destinos | Hooks e decorators do Fastify, relações no Prisma |
| 3. Entrega | Receber evento, fila, worker e assinatura | Redis, BullMQ, transação, HMAC |
| 4. Falhas | Novas tentativas, reenvio, idempotência, varredura e histórico | Backoff, jobs adiados, concorrência |
| 5. Proteção | SSRF, limites e segredos cifrados | Contadores no Redis, criptografia |
| 6. Observabilidade | Caminho do evento da API até a entrega, métricas da fila | OpenTelemetry |
| 7. Deploy | Imagem Docker e publicação na AWS, com alerta de custo | Dockerfile, AWS |

## Fica a critério de quem implementa

Limites exatos de validação, tamanho máximo do evento, tamanho de página, nomes de arquivos e a forma do deploy, definida na spec da fase 7.
