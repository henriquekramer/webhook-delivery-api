# Fase 3 — Entrega

**Objetivo:** a aplicação envia um evento uma vez, e cada destino que escuta aquele tipo recebe um `POST` assinado.

**Desenho:** [docs/DESIGN.md](../DESIGN.md), regras 3, 5, 6, 10 e 13. **Branch:** `feat/deliveries`.

**Abordagem:** a API grava o evento e as entregas no PostgreSQL e põe o id de cada entrega na fila. O worker, um programa separado, tira o id da fila, lê a entrega no banco, envia e grava o resultado. A fila só carrega ids: o conteúdo e o segredo nunca passam pelo Redis.

**Fica para a fase 4:** novas tentativas, `Idempotency-Key`, varredura, reenvio e histórico de tentativas. Nesta fase, a entrega é tentada uma vez e termina como `delivered` ou `failed`.

## Regras gerais

- As das fases anteriores.
- Dependências novas: `bullmq` 6, `ioredis` 6, que o BullMQ 6 não traz mais junto, e `pino`, para a API e o worker usarem o mesmo log. Só para testes e scripts: `standardwebhooks` e `@testcontainers/redis`.
- Redis 8 (`redis:8-alpine`), no `docker-compose.yml` e nos testes. Nova variável: `REDIS_URL`.
- O log traz ids, status e código de erro. Nunca o conteúdo do evento, o segredo ou a URL do destino, que pode conter um token.

## Arquivos

```
prisma/schema.prisma           + Event, Delivery e DeliveryStatus
src/events/schemas.ts          schemas de entrada e saída
src/events/routes.ts           POST /events e GET /events/:id
src/deliveries/signature.ts    assina o corpo
src/deliveries/send.ts         faz o POST
src/deliveries/deliver.ts      lê a entrega, envia e grava o resultado
src/deliveries/queue.ts        fila do BullMQ
src/deliveries/worker.ts       tira as entregas da fila
src/worker.ts                  sobe o worker
src/startup.ts                 início comum aos dois: configuração, log e banco
src/server.ts, src/app.ts      + fila
scripts/receiver.ts            destino de teste, que confere a assinatura
tests/app.ts                   + uma aplicação de teste com as suas chamadas
tests/destination.ts           destino dos testes, em uma porta livre
```

---

## Tarefa 1: receber um evento

**Produz:** modelos `Event` e `Delivery`; `POST /events`; `GET /events/:id`.

| Campo | Regra |
| --- | --- |
| `type` | o mesmo formato dos tipos de um destino, como `order.paid` |
| `data` | objeto JSON |
| corpo inteiro | até 256 KB; acima disso, 413 |

- Responde 202 com `id`, `type`, `createdAt` e `deliveries`, cada uma com `id`, `endpointId`, `status` e `finishedAt`. O `GET` acrescenta `data`.
- O evento e as entregas são gravados em um `create` aninhado do Prisma, que é uma transação: ou grava tudo, ou nada.
- `data` usa o tipo `json` do PostgreSQL, e não `jsonb`: o `jsonb` recusa o caractere `\u0000`, que é JSON válido, e a API responderia 500. O serviço não faz buscas dentro do conteúdo.
- `deliveries` tem o par `(event_id, endpoint_id)` único.

- [x] Testes em `tests/events.test.ts`:

```ts
it('cria uma entrega por destino ativo que escuta o tipo', async () => {
  // Quatro destinos: escuta, escuta e está inativo, escuta outro tipo, e de outra aplicação.
  const res = await loja.post('/events', { type: 'order.paid', data: { orderId: 42 } });

  expect(res.statusCode).toBe(202);
  expect(res.json().deliveries).toEqual([
    { id: expect.any(String), endpointId: estoque.id, status: 'pending', finishedAt: null },
  ]);
});
```

- [x] Mais: sem destino responde 202 com `deliveries: []`; `data` com acento, lista aninhada e `\u0000` volta igual no `GET`; tipo inválido, `data` que não é objeto e corpo sem `data` respondem 400; corpo grande demais, 413; evento de outra aplicação, 404; sem chave, 401.
- [x] Rodar e ver falhar. Implementar, com exemplo no Swagger.
- [x] Commit: `feat: recebimento de eventos`.

## Tarefa 2: assinar e enviar

**Produz:** `sign(secret: string, id: string, timestamp: number, body: string): string`; `send(request: { url: string; secret: string; id: string; body: string }, timeoutMs?: number): Promise<SendResult>`, com `SendResult = { ok: boolean; status: number | null; error: string | null }`.

- Assinatura: HMAC-SHA256 de `id.timestamp.body`, com os 32 bytes do segredo, em base64 e com o prefixo `v1,`.
- Cabeçalhos: `content-type: application/json`, `user-agent`, `webhook-id` (id do evento), `webhook-timestamp` (em segundos) e `webhook-signature`.
- Só 2xx é sucesso. Redirecionamento não é seguido e conta como falha. O corpo da resposta é descartado sem ser lido.
- `send` não lança erro de rede: devolve `error` com `TIMEOUT`, após 10 segundos, ou com o código do Node, como `ENOTFOUND`. Sem código, `NETWORK_ERROR`.

- [x] Testes em `tests/send.test.ts`, com um servidor HTTP local:

```ts
it('envia uma assinatura que a biblioteca oficial aceita', async () => {
  await send({ url, secret, id: 'evento-1', body });

  expect(new Webhook(secret).verify(received.body, received.headers)).toEqual(JSON.parse(body));
});

it.each([
  [200, true],
  [204, true],
  [302, false],
  [404, false],
  [500, false],
])('status %i: sucesso %s', async (status, ok) => { … });
```

- [x] Mais: corpo alterado não passa na verificação; corpo com acentos passa; o 302 não gera uma segunda requisição; destino que não responde dá `TIMEOUT` (com limite curto no teste); porta fechada e domínio inexistente dão erro sem lançar.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: envio assinado`.

## Tarefa 3: fila e worker

**Consome:** `send`.
**Produz:** `createDeliveryQueue(redisUrl: string, log): DeliveryQueue`, com `enqueue(ids: string[]): Promise<void>` e `close(): Promise<void>`; `deliver(db: PrismaClient, deliveryId: string, log): Promise<void>`; `createDeliveryWorker({ db, redisUrl, log }): Worker`; `buildApp({ db, queue, log })`; `npm run dev:worker` e `npm run start:worker`.

- A API enfileira **depois** de gravar no banco. Antes disso, o worker poderia procurar uma entrega que ainda não existe.
- **Redis fora do ar não derruba a API.** `enqueue` nunca lança e espera no máximo 1 segundo; o BullMQ guarda o pedido e o envia quando o Redis volta. Se a API reiniciar nesse intervalo, a entrega fica `pending` até a varredura da fase 4.
- A opção `enableOfflineQueue: false`, que a documentação do BullMQ recomenda para falhar rápido, não é usada: no teste com a versão 6.9.3, o `add` ficou esperando do mesmo jeito.
- O `jobId` é o id da entrega, para a mesma entrega não entrar duas vezes. O job é apagado ao terminar, com sucesso ou não: um job antigo com o mesmo id impediria a fase 4 de enfileirar de novo.
- `deliver` ignora entrega que não está `pending`. Se o destino foi desativado, termina como `failed` sem enviar.
- Corpo enviado: `{ "type", "timestamp", "data" }`, em que `timestamp` é a criação do evento.
- O worker faz até 10 envios ao mesmo tempo. No `SIGTERM`, para de pegar entregas novas e espera as que estão em andamento.

- [x] Redis no `docker-compose.yml`, só em `127.0.0.1`; `REDIS_URL` no `env.ts` e no `.env.example`; Redis dos testes no `global-setup.ts`, iniciado junto com o PostgreSQL.
- [x] Testes de `deliver` em `tests/deliver.test.ts`: 200 vira `delivered`; 500 vira `failed`; os dois gravam `finishedAt`; destino desativado vira `failed` sem requisição; entrega já concluída não é enviada de novo; id desconhecido não lança.
- [x] Testes em `tests/queue.test.ts`:

```ts
it('leva o evento da API até o destino', async () => {
  const event = (await loja.post('/events', { type: 'order.paid', data: { orderId: 42 } })).json();

  await vi.waitFor(async () => {
    const saved = (await loja.get(`/events/${event.id}`)).json();
    expect(saved.deliveries[0].status).toBe('delivered');
  });
  expect(received).toHaveLength(1);
});
```

- [x] Mais: a mesma entrega enfileirada duas vezes é enviada uma; `POST /events` responde 202 em menos de 2 segundos com o Redis fora do ar; `close` do worker espera o envio em andamento; o job no Redis só contém o id; o log não traz conteúdo, segredo nem URL.
- [x] Rodar e ver falhar. Implementar.
- [x] Verificar com os programas de verdade: parar o Redis, enviar um evento, religar e ver a entrega chegar.
- [x] Commit: `feat: fila e worker de entregas`.

## Tarefa 4: destino de teste, README e PR

**Produz:** `npm run receiver -- <segredo>`.

- [x] `scripts/receiver.ts`: sobe em `127.0.0.1:4000`, confere a assinatura com a biblioteca oficial e mostra o que chegou. Assinatura inválida responde 401. Com `--status 500`, responde sempre com esse status. `--port` permite subir mais de um destino. Testes em `tests/receiver.test.ts`.
- [x] README: do cadastro do destino até ver o evento chegar. Executar os comandos como estão escritos.
- [x] `CLAUDE.md`: os dois programas, a fila só com ids e o que não vai para o log.
- [x] `DESIGN.md`: a coluna `payload` de `events` passa a se chamar `data`, como no padrão Standard Webhooks.
- [x] Commit: `feat: destino de teste`. Push, PR e CI verde.

---

## Pronto quando

1. Com API, worker e destino de teste rodando, um `order.paid` enviado por `curl` aparece no terminal do destino, com a assinatura conferida.
2. `GET /events/:id` mostra a entrega como `delivered`, ou `failed` se o destino responder 500.
3. Com o worker parado, a API aceita eventos, e as entregas saem quando ele volta.
4. Com o Redis parado, a API continua respondendo.
5. As quatro verificações passam, localmente e no CI.
