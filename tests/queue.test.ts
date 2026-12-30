import { Writable } from 'node:stream';
import { Queue } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createDeliveryQueue, QUEUE_NAME, type DeliveryQueue } from '../src/deliveries/queue.ts';
import { createDeliveryWorker } from '../src/deliveries/worker.ts';
import { buildTestApp, createClient, type Client } from './app.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';
import { secretsKey } from './secrets-key.ts';

const redisUrl = inject('redisUrl');
const EVENT = { type: 'order.paid', data: { orderId: 'CONTEUDO-SIGILOSO' } };

/** A fila vista por fora, para conferir o que está no Redis. */
const redis = new Queue(QUEUE_NAME, { connection: { url: redisUrl } });

let logs: string;
const log = pino(
  new Writable({
    write(line, _encoding, done) {
      logs += line;
      done();
    },
  }),
);

let queue: DeliveryQueue;
let app: FastifyInstance;
let loja: Client;
let destination: Destination;
let worker: ReturnType<typeof createDeliveryWorker> | undefined;

beforeEach(async () => {
  logs = '';
  await redis.obliterate({ force: true });
  queue = createDeliveryQueue(redisUrl, log);
  app = buildTestApp({ queue, log });
  loja = await createClient(app, 'Loja');
  destination = await startDestination();
});

afterEach(async () => {
  await app.close();
  await worker?.close();
  worker = undefined;
  await queue.close();
  await destination.close();
});

afterAll(() => redis.close());

/** Sem esperas informadas, uma falha encerra a entrega: a maioria dos testes não trata delas. */
const startWorker = (retryDelaysMs: number[] = []) => {
  worker = createDeliveryWorker({
    db,
    redisUrl,
    log,
    secretsKey,
    allowPrivate: true,
    retryDelaysMs,
  });
  return worker;
};

async function createEndpoint(path = '/'): Promise<{ id: string; secret: string }> {
  const url = destination.url + path;
  return (await loja.post('/endpoints', { url, eventTypes: ['order.paid'] })).json();
}

const statusOf = async (eventId: string) =>
  (await loja.get(`/events/${eventId}`)).json().deliveries[0].status;

it('leva o evento da API até o destino', async () => {
  startWorker();
  await createEndpoint();

  const { id } = (await loja.post('/events', EVENT)).json();

  await vi.waitFor(async () => expect(await statusOf(id)).toBe('delivered'), 5000);
  expect(destination.received).toHaveLength(1);
});

it('avisa o destino uma vez só quando o evento chega repetido', async () => {
  startWorker();
  await createEndpoint();
  const send = () => loja.post('/events', EVENT, { 'idempotency-key': 'pedido-42-pago' });

  const { id } = (await send()).json();
  await vi.waitFor(async () => expect(await statusOf(id)).toBe('delivered'), 5000);
  await send();

  await vi.waitFor(async () => expect(await redis.getJobs()).toEqual([]), 5000);
  expect(destination.received).toHaveLength(1);
});

it('tenta de novo sozinho até o destino voltar', async () => {
  startWorker([200, 200]);
  await createEndpoint('/recovers');

  const { id } = (await loja.post('/events', EVENT)).json();

  await vi.waitFor(() => expect(destination.received).toHaveLength(1), 5000);
  expect(await statusOf(id)).toBe('pending');
  await vi.waitFor(async () => expect(await statusOf(id)).toBe('delivered'), 5000);
  expect(destination.received).toHaveLength(2);
  await vi.waitFor(async () => expect(await redis.getJobs()).toEqual([]), 5000);
});

it('deixa o job adiado no Redis até a próxima tentativa', async () => {
  startWorker([60_000]);
  await createEndpoint('/500');
  const { id, deliveries } = (await loja.post('/events', EVENT)).json();

  await vi.waitFor(async () => expect(await redis.getDelayedCount()).toBe(1), 5000);

  const { nextAttemptAt } = (await loja.get(`/events/${id}`)).json().deliveries[0];
  const [job] = await redis.getDelayed();
  expect(job!.id).toBe(deliveries[0].id);
  expect(job!.timestamp + job!.delay).toBeCloseTo(Date.parse(nextAttemptAt), -3);
  // Adiar não é erro do worker.
  expect(logs).not.toContain('Erro no worker');
});

it('aceita eventos com o worker parado e entrega quando ele volta', async () => {
  await createEndpoint();
  const { id } = (await loja.post('/events', EVENT)).json();
  expect(await statusOf(id)).toBe('pending');

  startWorker();

  await vi.waitFor(async () => expect(await statusOf(id)).toBe('delivered'), 5000);
});

it('guarda no Redis só o id, uma vez por entrega', async () => {
  await createEndpoint();
  const [delivery] = (await loja.post('/events', EVENT)).json().deliveries;

  await queue.enqueue([delivery.id]);

  const jobs = await redis.getJobs();
  expect(jobs.map((job) => job.data)).toEqual([{ deliveryId: delivery.id }]);
});

it('apaga o job ao terminar, com sucesso ou não', async () => {
  startWorker();
  await createEndpoint();
  await createEndpoint('/500');
  await loja.post('/events', EVENT);

  await vi.waitFor(async () => {
    expect(await db.delivery.count({ where: { status: 'pending' } })).toBe(0);
    expect(await redis.getJobs()).toEqual([]);
  }, 5000);
});

it('reenvia pela API uma entrega que falhou', async () => {
  startWorker();
  const { id: endpointId } = await createEndpoint('/500');
  const { id, deliveries } = (await loja.post('/events', EVENT)).json();
  await vi.waitFor(async () => {
    expect(await statusOf(id)).toBe('failed');
    expect(await redis.getJobs()).toEqual([]);
  }, 5000);
  await loja.patch(`/endpoints/${endpointId}`, { url: destination.url });

  await loja.post(`/deliveries/${deliveries[0].id}/retry`);

  await vi.waitFor(async () => expect(await statusOf(id)).toBe('delivered'), 5000);
});

it('ao encerrar, o worker termina o envio em andamento', async () => {
  const running = startWorker();
  await createEndpoint('/slow');
  const { id } = (await loja.post('/events', EVENT)).json();
  await vi.waitFor(() => expect(destination.received).toHaveLength(1), 5000);
  expect(await statusOf(id)).toBe('pending');

  await running.close();

  expect(await statusOf(id)).toBe('delivered');
});

it('continua aceitando eventos com o Redis fora do ar', async () => {
  const offline = createDeliveryQueue('redis://127.0.0.1:1', log);
  const offlineApp = buildTestApp({ queue: offline, log });
  const client = await createClient(offlineApp, 'Outra');
  await client.post('/endpoints', { url: destination.url, eventTypes: ['order.paid'] });

  const start = performance.now();
  const res = await client.post('/events', EVENT);

  expect(res.statusCode).toBe(202);
  expect(performance.now() - start).toBeLessThan(2000);
  expect(logs).toContain('Redis');

  await offlineApp.close();
  await offline.close();
});

it('não põe no log o conteúdo, o segredo nem a URL do destino', async () => {
  startWorker();
  const { secret } = await createEndpoint('/?token=abc');
  await createEndpoint('/500?token=abc');
  await loja.post('/events', EVENT);
  await vi.waitFor(async () => {
    expect(await db.delivery.count({ where: { status: 'pending' } })).toBe(0);
  }, 5000);

  expect(logs).toContain('deliveryId');
  expect(logs).not.toContain('CONTEUDO-SIGILOSO');
  expect(logs).not.toContain(secret);
  expect(logs).not.toContain(destination.url);
});
