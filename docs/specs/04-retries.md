# Fase 4 — Falhas

**Objetivo:** um destino fora do ar por algum tempo ainda recebe o aviso, cada tentativa fica registrada, e um evento enviado duas vezes por engano conta como um só.

**Desenho:** [docs/DESIGN.md](../DESIGN.md), regras 4, 7, 8, 9, 10 e 11. **Branch:** `feat/retries`.

**Abordagem:** o PostgreSQL decide quando será a próxima tentativa, e o Redis só acorda o worker na hora certa. A cada falha, o worker grava a tentativa e o horário da próxima no banco e adia o mesmo job até lá. Se o Redis perder a fila, uma varredura a refaz a partir do banco.

**Alternativa descartada:** as opções `attempts` e `backoff` do BullMQ. São menos código, mas a contagem e o horário ficariam só no Redis: perdida a fila, a entrega recomeçaria do zero, e a API não teria como mostrar a próxima tentativa.

**Fica para depois:** desativar sozinho um destino que só falha, limite de envios por destino (fase 5) e métricas (fase 6).

## Regras gerais

- As das fases anteriores. Nenhuma dependência nova.
- `pending` passa a significar "ainda vai ser tentada". `failed` só aparece quando as tentativas acabam.
- Horários e contagem de tentativas vêm sempre do banco, nunca do job.

## Arquivos

```
prisma/schema.prisma           + DeliveryAttempt, campos de Delivery e idempotencyKey em Event
src/deliveries/deliver.ts      grava a tentativa e calcula a próxima
src/deliveries/send.ts         + duração do envio
src/deliveries/worker.ts       adia o job até a próxima tentativa
src/deliveries/queue.ts        + add, que espera o Redis; encerramento com limite
src/deliveries/sweep.ts        devolve à fila as entregas que ficaram de fora
src/deliveries/time-limit.ts   espera uma promessa só até um limite
src/deliveries/schemas.ts      schemas das consultas
src/deliveries/routes.ts       GET /deliveries, GET /deliveries/:id e POST /deliveries/:id/retry
src/events/routes.ts           + Idempotency-Key
src/worker.ts, src/server.ts   + varredura; encerramento com limite
```

---

## Tarefa 1: novas tentativas e histórico

**Produz:** modelo `DeliveryAttempt`; `deliver(db, deliveryId, log): Promise<Date | null>`, que devolve quando tentar de novo, ou `null` se acabou; `SendResult` com `durationMs: number`.

| Tentativa | Espera antes dela | Tempo desde a primeira |
| --- | --- | --- |
| 1 | nenhuma | 0 |
| 2 | 1 min | 1 min |
| 3 | 5 min | 6 min |
| 4 | 30 min | 36 min |
| 5 | 2 h | 2 h 36 min |

- `delivery_attempts`: `id`, `delivery_id`, `number`, `response_status`, `error`, `duration_ms`, `attempted_at`. O par `(delivery_id, number)` é único.
- `deliveries` ganha `next_attempt_at`, nulo quando a entrega termina, e `cycle_attempts`, as tentativas do ciclo atual. O total sai do histórico; o reenvio manual da tarefa 3 zera só o ciclo.
- `next_attempt_at` começa com a hora da criação. Na migration, as entregas `pending` que já existem recebem a hora atual, e as concluídas ficam com nulo.
- A tentativa e a mudança na entrega são gravadas em uma transação.
- Toda falha é tentada de novo, inclusive 4xx: um 404 pode ser só um deploy do destino em andamento.
- Destino desativado: a entrega termina como `failed` na próxima tentativa, sem envio. O histórico registra `ENDPOINT_DISABLED`, para explicar o motivo.
- O worker usa `job.moveToDelayed` e lança `DelayedError`, o meio que o BullMQ oferece para adiar o mesmo job. Testado na versão 6.9.3: o job não conta como falha e fica no Redis até a hora.
- Se o job rodar antes de `next_attempt_at`, `deliver` não envia e devolve esse horário. Acontece quando o worker cai entre gravar a tentativa e adiar o job.
- `GET /events/:id` passa a mostrar `nextAttemptAt` em cada entrega.

- [x] Testes em `tests/deliver.test.ts`:

```ts
it('depois de cada falha, marca a próxima tentativa', async () => {
  const { id } = await createDelivery('/500');

  for (const minutes of [1, 5, 30, 120]) {
    const next = await deliver(db, id, log);
    expect(minutesFromNow(next)).toBeCloseTo(minutes, 1);
    expect(await find(id)).toMatchObject({ status: 'pending', nextAttemptAt: next });
    await makeDue(id);
  }

  expect(await deliver(db, id, log)).toBeNull();
  expect(await find(id)).toMatchObject({ status: 'failed', nextAttemptAt: null });
});
```

- [x] Mais: o histórico traz as cinco tentativas numeradas, com status, erro e duração; um destino que volta na segunda tentativa termina como `delivered` com duas; o `webhook-id` é igual em todas; job adiantado não envia; destino desativado registra `ENDPOINT_DISABLED`.
- [x] Em `tests/queue.test.ts`, com esperas curtas passadas a `createDeliveryWorker`: um destino que falha uma vez e volta recebe o aviso sem ninguém agir, e o job sai do Redis no fim.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: novas tentativas e histórico`.

## Tarefa 2: varredura e encerramento

**Produz:** `sweep(db, queue, log): Promise<number>`; `DeliveryQueue.add(ids)`, que espera o Redis confirmar. `enqueue` passa a ser o `add` com limite de 1 segundo, sem lançar.

- O worker faz uma varredura ao subir e depois uma por minuto: busca entregas `pending` com `next_attempt_at` vencido há mais de 1 minuto e as põe na fila, até 1000 por vez, das mais antigas para as mais novas.
- Não é preciso perguntar ao Redis o que já está na fila: o `jobId` é o id da entrega, e o BullMQ ignora um id que já existe, esteja esperando, adiado ou em andamento. Pelo mesmo motivo, dois workers podem varrer ao mesmo tempo.
- A varredura usa um temporizador do Node, e não um job repetido do BullMQ: ela existe para quando o Redis falha, então não deve depender dele.
- Cada varredura espera o Redis antes da próxima, para não acumular pedidos enquanto ele está fora do ar.

**Correção da fase 3:** se o Redis cai depois de conectado e há um pedido esperando por ele, `queue.close()` não termina, e a API não encerra no `SIGTERM`. O mesmo ocorre no worker com um envio em andamento. O encerramento passa a ter limite: 1 segundo na fila da API, seguido de `disconnect()`, e 15 segundos no worker, mais que os 10 de um envio.

- [x] Teste do encerramento, com um caminho próprio até o Redis, cortado no meio. Ver falhar e corrigir.
- [x] Commit: `fix: encerramento com o Redis fora do ar`.
- [x] Testes em `tests/sweep.test.ts`: entrega vencida e fora da fila volta e é entregue; não toca nas concluídas, nas futuras nem nas que venceram há menos de 1 minuto; a que já está na fila não é duplicada nem adiantada.
- [x] Rodar e ver falhar. Implementar.
- [x] Verificar com os programas de verdade: apagar o Redis com entregas pendentes, subir outro vazio e ver as entregas saírem.
- [x] Commit: `feat: varredura de entregas pendentes`.

## Tarefa 3: consultas e reenvio

**Produz:** `GET /deliveries`, `GET /deliveries/:id` e `POST /deliveries/:id/retry`.

- **Lista:** da mais nova para a mais antiga, com os filtros `status` e `endpointId`. Responde `{ items, nextCursor }`; `limit` vai de 1 a 100, com padrão 20. Para a página seguinte, `cursor` recebe o `nextCursor` anterior, que é nulo na última.
- Paginação por cursor, e não por número de página: com entregas chegando o tempo todo, a página 2 repetiria itens da 1.
- **Detalhe:** a entrega com `attempts`, da primeira para a última.
- **Reenvio:** só de entrega `failed`. Ela volta para `pending`, com um ciclo novo de cinco tentativas, e entra na fila. Responde 202. A numeração do histórico continua.
- Nos outros estados, 409 `DELIVERY_NOT_FAILED`. Com o destino desativado, 409 `ENDPOINT_DISABLED`.
- A mudança é um `UPDATE` que exige `status = 'failed'`: em dois pedidos simultâneos, só um passa.

- [ ] Testes em `tests/deliveries.test.ts`: filtros, sozinhos e juntos; páginas sem repetir nem pular, mesmo com entregas novas no meio; `limit` e `cursor` inválidos respondem 400; entrega de outra aplicação não aparece na lista e responde 404 no detalhe e no reenvio; histórico na ordem.
- [ ] Reenvio: a entrega é enviada e o histórico continua em 6; `pending` e `delivered` respondem 409; destino desativado, 409; dois pedidos simultâneos dão um 202 e um 409.
- [ ] Rodar e ver falhar. Implementar, com exemplos no Swagger.
- [ ] Commit: `feat: consulta e reenvio de entregas`.

## Tarefa 4: evento repetido

**Produz:** cabeçalho opcional `Idempotency-Key` em `POST /events`.

- Texto de 1 a 255 caracteres, escolhido por quem envia, como `pedido-42-pago`. Único por aplicação: `(application_id, idempotency_key)`.
- Mesma chave e mesmo conteúdo: responde 202 com o evento original e não cria nem enfileira nada.
- Mesma chave com `type` ou `data` diferente: 409 `IDEMPOTENCY_CONFLICT`. A ordem dos campos de `data` não conta como diferença.
- A API tenta gravar e, se o banco recusar a chave repetida, busca o original. Consultar antes de gravar falharia com dois pedidos simultâneos.
- Sem o cabeçalho, nada muda: cada pedido cria um evento.

- [ ] Testes em `tests/events.test.ts`: repetição devolve o mesmo `id` e o destino recebe um aviso só; campos em outra ordem contam como iguais; conteúdo diferente, 409; cinco pedidos simultâneos criam um evento; a mesma chave em outra aplicação cria outro; chave vazia ou longa demais, 400.
- [ ] Rodar e ver falhar. Implementar, com o cabeçalho no Swagger.
- [ ] Commit: `feat: Idempotency-Key`.

## Tarefa 5: README e PR

- [ ] README: ver uma nova tentativa acontecer, consultar o histórico, reenviar e usar o `Idempotency-Key`. Executar os comandos como estão escritos.
- [ ] `DESIGN.md`: campos novos de `deliveries`, 4xx também é tentado de novo, quando um destino desativado encerra a entrega e a varredura sem job repetido. `CLAUDE.md`: o banco decide a próxima tentativa.
- [ ] Commit: `docs: novas tentativas e histórico`. Push, PR e CI verde.

---

## Pronto quando

1. Um evento enviado com o destino desligado chega sozinho cerca de 1 minuto depois, com o destino já ligado, e o histórico mostra as duas tentativas.
2. Uma entrega `failed` é reenviada pela API.
3. Com o Redis apagado e recriado vazio, as entregas pendentes ainda saem.
4. O mesmo `Idempotency-Key` enviado duas vezes gera um evento só.
5. A API e o worker encerram com o Redis fora do ar.
6. As quatro verificações passam, localmente e no CI.
