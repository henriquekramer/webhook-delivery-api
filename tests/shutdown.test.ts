import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { Queue } from 'bullmq';
import { pino } from 'pino';
import { afterAll, afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createDeliveryQueue, QUEUE_NAME } from '../src/deliveries/queue.ts';
import { createDeliveryWorker, stopWorker } from '../src/deliveries/worker.ts';
import { buildTestApp, createClient } from './app.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';
import { startRedisLink, type RedisLink } from './redis-link.ts';
import { secretsKey } from './secrets-key.ts';

const EVENT = { type: 'order.paid', data: { orderId: 42 } };
const log = pino({ level: 'silent' });
const redis = new Queue(QUEUE_NAME, { connection: { url: inject('redisUrl') } });

let link: RedisLink;
let destination: Destination;
let server: ChildProcess | undefined;

beforeEach(async () => {
  await redis.obliterate({ force: true });
  link = await startRedisLink(inject('redisUrl'));
  destination = await startDestination();
});

afterEach(async () => {
  server?.kill('SIGKILL');
  server = undefined;
  link.cut();
  await destination.close();
});

afterAll(() => redis.close());

it('a API encerra mesmo com o Redis fora do ar e um pedido esperando por ele', async () => {
  const port = await freePort();
  server = spawn(process.execPath, ['src/server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DATABASE_URL: inject('databaseUrl'),
      REDIS_URL: link.url,
      SECRETS_KEY: secretsKey.toString('base64'),
    },
    stdio: 'ignore',
  });
  const exited = once(server, 'exit');
  const url = `http://127.0.0.1:${port}`;
  await vi.waitFor(async () => expect((await fetch(`${url}/health`)).ok).toBe(true), 10_000);

  const { headers } = await createClientWithEndpoint();
  const send = () =>
    fetch(`${url}/events`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(EVENT),
    });

  // O primeiro garante que a API já estava conectada.
  expect((await send()).status).toBe(202);
  expect(await redis.count()).toBe(1);
  link.cut();
  expect((await send()).status).toBe(202);

  server.kill('SIGTERM');

  // Código 0 e nenhum sinal: saiu sozinha, sem ninguém forçar.
  expect(await exited).toEqual([0, null]);
}, 15_000);

it('o worker desiste de esperar o Redis, mas grava o envio que estava em andamento', async () => {
  const worker = createDeliveryWorker({
    db,
    redisUrl: link.url,
    log,
    secretsKey,
    allowPrivate: true,
  });
  const { client } = await createClientWithEndpoint('/slow');
  const { deliveries } = (await client.post('/events', EVENT)).json();
  await redis.add('deliver', { deliveryId: deliveries[0].id }, { jobId: deliveries[0].id });
  await vi.waitFor(() => expect(destination.received).toHaveLength(1), 5000);
  link.cut();

  expect(await stopWorker(worker, 1000)).toBe(false);

  expect((await db.delivery.findFirstOrThrow()).status).toBe('delivered');
});

it('com o Redis no ar, o worker encerra sem esperar o limite', async () => {
  const worker = createDeliveryWorker({
    db,
    redisUrl: link.url,
    log,
    secretsKey,
    allowPrivate: true,
  });
  await worker.waitUntilReady();

  expect(await stopWorker(worker, 5000)).toBe(true);
});

it('a fila encerra na hora com o Redis no ar', async () => {
  const queue = createDeliveryQueue(link.url, log);
  await queue.enqueue(['01a2bcf4-883c-71fb-97cd-b63574179a6c']);

  const start = performance.now();
  await queue.close();

  expect(performance.now() - start).toBeLessThan(500);
});

async function createClientWithEndpoint(path = '/') {
  const client = await createClient(buildTestApp(), 'Loja');
  await client.post('/endpoints', { url: destination.url + path, eventTypes: ['order.paid'] });
  return { client, headers: client.headers };
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  return port;
}
