import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliver as deliverWith } from '../src/deliveries/deliver.ts';
import type { DeliveryQueue } from '../src/deliveries/queue.ts';
import type { DeliveryStatus } from '../src/generated/client.ts';
import { buildTestApp, createClient, type Client } from './app.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';
import { secretsKey } from './secrets-key.ts';

const log = pino({ level: 'silent' });
const EVENT = { type: 'order.paid', data: { orderId: 42 } };
const UNKNOWN_ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';
const ISO_DATE = /^\d{4}-\d\d-\d\dT.*Z$/;

/** Os destinos dos testes ficam nesta máquina. */
const deliver = (id: string, retryDelaysMs?: number[]) =>
  deliverWith(db, id, log, {
    secretsKey,
    allowPrivate: true,
    ...(retryDelaysMs && { retryDelaysMs }),
  });

const enqueue = vi.fn<DeliveryQueue['enqueue']>(async () => {});

let app: FastifyInstance;
let loja: Client;
let outra: Client;
let destination: Destination;

beforeEach(async () => {
  enqueue.mockClear();
  app = buildTestApp({ queue: { add: async () => {}, enqueue, close: async () => {} } });
  loja = await createClient(app, 'Loja');
  outra = await createClient(app, 'Outra');
  destination = await startDestination();
});

afterEach(async () => {
  await app.close();
  await destination.close();
});

async function createEndpoint(client = loja, path = '/'): Promise<string> {
  const body = { url: destination.url + path, eventTypes: [EVENT.type] };
  return (await client.post('/endpoints', body)).json().id;
}

/** Envia um evento e devolve os ids das entregas. */
async function sendEvent(client = loja): Promise<string[]> {
  const { deliveries } = (await client.post('/events', EVENT)).json();
  return deliveries.map(({ id }: { id: string }) => id);
}

const setStatus = (id: string, status: DeliveryStatus) =>
  db.delivery.update({
    where: { id },
    data: { status, ...(status !== 'pending' && { nextAttemptAt: null, finishedAt: new Date() }) },
  });

/** Gasta as cinco tentativas, sem as esperas entre elas. */
async function failFiveTimes(id: string) {
  for (let i = 0; i < 5; i++) await deliver(id, [0, 0, 0, 0]);
}

const idsOf = (res: { json: () => { items: { id: string }[] } }) =>
  res.json().items.map(({ id }) => id);

describe('GET /deliveries', () => {
  it('lista da mais nova para a mais antiga', async () => {
    const endpointId = await createEndpoint();
    const [first] = await sendEvent();
    const [second] = await sendEvent();

    const res = await loja.get('/deliveries');

    expect(res.statusCode).toBe(200);
    expect(idsOf(res)).toEqual([second, first]);
    expect(res.json()).toEqual({
      items: expect.any(Array),
      nextCursor: null,
    });
    expect(res.json().items[0]).toEqual({
      id: second,
      eventId: expect.any(String),
      endpointId,
      status: 'pending',
      createdAt: expect.stringMatching(ISO_DATE),
      finishedAt: null,
      nextAttemptAt: expect.stringMatching(ISO_DATE),
    });
  });

  it('filtra por situação e por destino, sozinhos e juntos', async () => {
    const estoque = await createEndpoint();
    const nota = await createEndpoint();
    await sendEvent();
    const deliveries = await db.delivery.findMany();
    const doEstoque = deliveries.find(({ endpointId }) => endpointId === estoque)!.id;
    const daNota = deliveries.find(({ endpointId }) => endpointId === nota)!.id;
    await setStatus(doEstoque, 'failed');

    expect(idsOf(await loja.get('/deliveries?status=failed'))).toEqual([doEstoque]);
    expect(idsOf(await loja.get(`/deliveries?endpointId=${nota}`))).toEqual([daNota]);
    expect(idsOf(await loja.get(`/deliveries?status=failed&endpointId=${nota}`))).toEqual([]);
  });

  it('pagina sem repetir nem pular, mesmo com entregas novas no meio', async () => {
    await createEndpoint();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.unshift(...(await sendEvent()));

    const first = await loja.get('/deliveries?limit=2');
    await sendEvent();
    const second = await loja.get(`/deliveries?limit=2&cursor=${first.json().nextCursor}`);
    const third = await loja.get(`/deliveries?limit=2&cursor=${second.json().nextCursor}`);

    expect([first, second, third].map(idsOf)).toEqual([
      ids.slice(0, 2),
      ids.slice(2, 4),
      ids.slice(4),
    ]);
    expect(third.json().nextCursor).toBeNull();
  });

  it('a última página cheia não aponta para uma vazia', async () => {
    await createEndpoint();
    await sendEvent();
    await sendEvent();

    expect((await loja.get('/deliveries?limit=2')).json().nextCursor).toBeNull();
  });

  it('traz 20 por página quando não se pede outro tamanho', async () => {
    await createEndpoint();
    for (let i = 0; i < 21; i++) await sendEvent();

    const res = await loja.get('/deliveries');

    expect(res.json().items).toHaveLength(20);
    expect(res.json().nextCursor).toBe(res.json().items[19].id);
  });

  it.each([
    ['limit', '0'],
    ['limit', '101'],
    ['limit', '1.5'],
    ['limit', 'abc'],
    ['cursor', '123'],
    ['status', 'outro'],
    ['endpointId', '123'],
  ])('recusa %s=%s', async (name, value) => {
    const res = await loja.get(`/deliveries?${name}=${value}`);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual([{ path: name, message: expect.any(String) }]);
  });

  it('não mostra entregas de outra aplicação, nem pelo filtro', async () => {
    const endpointId = await createEndpoint();
    await sendEvent();

    expect(idsOf(await outra.get('/deliveries'))).toEqual([]);
    expect(idsOf(await outra.get(`/deliveries?endpointId=${endpointId}`))).toEqual([]);
  });

  it('exige a API key', async () => {
    expect((await app.inject({ method: 'GET', url: '/deliveries' })).statusCode).toBe(401);
  });
});

describe('GET /deliveries/:id', () => {
  it('mostra a entrega com as tentativas, da primeira para a última', async () => {
    await createEndpoint(loja, '/recovers');
    const [id] = await sendEvent();
    await deliver(id!, [0]);
    await deliver(id!, [0]);

    const res = await loja.get(`/deliveries/${id}`);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, status: 'delivered', nextAttemptAt: null });
    expect(res.json().attempts).toEqual(
      [503, 200].map((responseStatus, index) => ({
        number: index + 1,
        responseStatus,
        error: null,
        durationMs: expect.any(Number),
        attemptedAt: expect.stringMatching(ISO_DATE),
      })),
    );
  });

  it('responde igual para entrega de outra aplicação e para a que não existe', async () => {
    await createEndpoint();
    const [id] = await sendEvent();
    const alheia = await outra.get(`/deliveries/${id}`);
    const inexistente = await outra.get(`/deliveries/${UNKNOWN_ID}`);

    expect(alheia.statusCode).toBe(404);
    expect(alheia.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Entrega não encontrada.' },
    });
    expect(inexistente.json()).toEqual(alheia.json());
  });
});

describe('POST /deliveries/:id/retry', () => {
  it('começa um ciclo novo e continua a numeração do histórico', async () => {
    const endpointId = await createEndpoint(loja, '/500');
    const [id] = await sendEvent();
    await failFiveTimes(id!);
    enqueue.mockClear();

    const res = await loja.post(`/deliveries/${id}/retry`);

    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({
      id,
      status: 'pending',
      finishedAt: null,
      nextAttemptAt: expect.stringMatching(ISO_DATE),
    });
    expect(enqueue.mock.calls).toEqual([[[id]]]);

    // Ciclo novo: a sexta falha volta a esperar 1 minuto, como a primeira.
    const next = await deliver(id!);
    expect((next!.getTime() - Date.now()) / 60_000).toBeCloseTo(1, 1);

    // O destino foi corrigido: vale a URL de agora, e não a de quando o evento chegou.
    await loja.patch(`/endpoints/${endpointId}`, { url: destination.url });
    await db.delivery.update({ where: { id }, data: { nextAttemptAt: new Date() } });
    await deliver(id!);

    const { status, attempts } = (await loja.get(`/deliveries/${id}`)).json();
    expect(status).toBe('delivered');
    expect(attempts.map(({ number }: { number: number }) => number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it.each(['pending', 'delivered'] as const)('recusa uma entrega %s', async (status) => {
    await createEndpoint();
    const [id] = await sendEvent();
    await setStatus(id!, status);
    enqueue.mockClear();

    const res = await loja.post(`/deliveries/${id}/retry`);

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('DELIVERY_NOT_FAILED');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('recusa quando o destino está desativado', async () => {
    const endpointId = await createEndpoint();
    const [id] = await sendEvent();
    await setStatus(id!, 'failed');
    await loja.patch(`/endpoints/${endpointId}`, { active: false });

    const res = await loja.post(`/deliveries/${id}/retry`);

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ENDPOINT_DISABLED');
    expect((await loja.get(`/deliveries/${id}`)).json().status).toBe('failed');
  });

  it('em pedidos simultâneos, só um passa', async () => {
    await createEndpoint();
    const [id] = await sendEvent();
    await setStatus(id!, 'failed');
    enqueue.mockClear();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => loja.post(`/deliveries/${id}/retry`)),
    );

    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([202, 409, 409, 409, 409]);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('não reenvia entrega de outra aplicação', async () => {
    await createEndpoint();
    const [id] = await sendEvent();
    await setStatus(id!, 'failed');

    const res = await outra.post(`/deliveries/${id}/retry`);

    expect(res.statusCode).toBe(404);
    expect((await loja.get(`/deliveries/${id}`)).json().status).toBe('failed');
  });
});
