import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { pino } from 'pino';
import { afterAll, afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createEndpointLimiter } from '../src/deliveries/endpoint-limit.ts';
import { createDeliveryQueue, QUEUE_NAME } from '../src/deliveries/queue.ts';
import { createDeliveryWorker } from '../src/deliveries/worker.ts';
import { createRedis } from '../src/redis.ts';
import { buildTestApp, createClient } from './app.ts';
import { db } from './db.ts';
import { startDestination } from './destination.ts';
import { startRedisLink, type RedisLink } from './redis-link.ts';
import { secretsKey } from './secrets-key.ts';

const redisUrl = inject('redisUrl');
const log = pino({ level: 'silent' });
const jobs = new Queue(QUEUE_NAME, { connection: { url: redisUrl } });

let link: RedisLink;
let redis: ReturnType<typeof createRedis>;

beforeEach(async () => {
  await jobs.obliterate({ force: true });
  link = await startRedisLink(redisUrl);
  redis = createRedis(link.url, log);
  await vi.waitFor(() => expect(redis.status).toBe('ready'), 5000);
});

afterEach(() => {
  vi.useRealTimers();
  redis.disconnect();
  link.cut();
});

afterAll(() => jobs.close());

/** Para o relógio, para todas as reservas caírem no mesmo segundo. */
const stopClockAt = (time: string) =>
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`2026-12-29T12:00:${time}Z`) });

const at = (time: string) => new Date(`2026-12-29T12:00:${time}Z`);

it('libera 10 por segundo e espalha as outras pelos segundos seguintes', async () => {
  stopClockAt('00.400');
  const limiter = createEndpointLimiter(redis, log);
  const endpointId = randomUUID();

  const slots = [];
  for (let i = 0; i < 25; i++) slots.push(await limiter.reserve(endpointId));

  expect(slots.slice(0, 10)).toEqual(Array(10).fill(null));
  expect(slots.slice(10, 20)).toEqual(Array(10).fill(at('01.000')));
  expect(slots.slice(20)).toEqual(Array(5).fill(at('02.000')));
});

it('recomeça a contar no segundo seguinte', async () => {
  stopClockAt('00.400');
  const limiter = createEndpointLimiter(redis, log);
  const endpointId = randomUUID();
  for (let i = 0; i < 11; i++) await limiter.reserve(endpointId);

  stopClockAt('01.000');

  expect(await limiter.reserve(endpointId)).toBeNull();
});

it('conta cada destino separadamente e soma os envios de todos os workers', async () => {
  stopClockAt('00.400');
  const endpointId = randomUUID();
  const [first, second] = [createEndpointLimiter(redis, log), createEndpointLimiter(redis, log)];
  for (let i = 0; i < 10; i++) await first.reserve(endpointId);

  expect(await second.reserve(endpointId)).toEqual(at('01.000'));
  expect(await second.reserve(randomUUID())).toBeNull();
});

it.each([
  ['fora do ar', () => link.cut()],
  ['travado, sem responder', () => link.freeze()],
])('com o Redis %s, libera o envio sem demora', async (_name, breakRedis) => {
  const limiter = createEndpointLimiter(redis, log);
  breakRedis();

  const start = performance.now();
  expect(await limiter.reserve(randomUUID())).toBeNull();
  expect(performance.now() - start).toBeLessThan(1000);
});

it('entrega tudo aos poucos, sem gastar tentativas nem atrasar outro destino', async () => {
  const [busy, calm] = [await startDestination(), await startDestination()];
  const queue = createDeliveryQueue(redisUrl, log);
  const loja = await createClient(buildTestApp({ queue }), 'Loja');
  await loja.post('/endpoints', { url: busy.url, eventTypes: ['order.paid'] });
  await loja.post('/endpoints', { url: calm.url, eventTypes: ['order.sent'] });
  // Com o worker parado, as entregas se acumulam. As do outro destino ficam no fim da fila.
  for (let i = 0; i < 25; i++) await loja.post('/events', { type: 'order.paid', data: { i } });
  for (let i = 0; i < 5; i++) await loja.post('/events', { type: 'order.sent', data: { i } });

  const worker = createDeliveryWorker({ db, redisUrl, log, secretsKey, allowPrivate: true });
  try {
    await vi.waitFor(() => expect(calm.received).toHaveLength(5), 5000);
    // Até aqui passou no máximo uma virada de segundo.
    expect(busy.received.length).toBeLessThanOrEqual(20);

    await vi.waitFor(
      async () => expect(await db.delivery.count({ where: { status: 'delivered' } })).toBe(30),
      10_000,
    );
    expect(busy.received).toHaveLength(25);
    expect(await db.deliveryAttempt.count()).toBe(30);
  } finally {
    await worker.close();
    await queue.close();
    await busy.close();
    await calm.close();
  }
}, 20_000);
