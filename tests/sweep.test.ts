import { setTimeout } from 'node:timers/promises';
import { Queue } from 'bullmq';
import { pino } from 'pino';
import { afterAll, afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createApplication } from '../src/auth/applications.ts';
import { createDeliveryQueue, QUEUE_NAME, type DeliveryQueue } from '../src/deliveries/queue.ts';
import { startSweeping, sweep } from '../src/deliveries/sweep.ts';
import { createDeliveryWorker } from '../src/deliveries/worker.ts';
import { encryptSecret, generateSecret } from '../src/endpoints/secret.ts';
import type { DeliveryStatus } from '../src/generated/client.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';
import { secretsKey } from './secrets-key.ts';

const redisUrl = inject('redisUrl');
const log = pino({ level: 'silent' });
const redis = new Queue(QUEUE_NAME, { connection: { url: redisUrl } });

let queue: DeliveryQueue;
let destination: Destination;

beforeEach(async () => {
  await redis.obliterate({ force: true });
  queue = createDeliveryQueue(redisUrl, log);
  destination = await startDestination();
});

afterEach(async () => {
  await queue.close();
  await destination.close();
});

afterAll(() => redis.close());

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/** Uma entrega que está só no banco. */
async function createDelivery(nextAttemptAt: Date | null, status: DeliveryStatus = 'pending') {
  const { id: applicationId } = await createApplication(db, 'Loja');
  const endpoint = await db.endpoint.create({
    data: {
      applicationId,
      url: destination.url,
      eventTypes: ['order.paid'],
      secret: encryptSecret(generateSecret(), secretsKey),
    },
  });
  const { id } = await db.delivery.create({
    data: {
      status,
      nextAttemptAt,
      endpoint: { connect: { id: endpoint.id } },
      event: { create: { applicationId, type: 'order.paid', data: {} } },
    },
  });
  return id;
}

const queuedIds = async () => (await redis.getJobs()).map(({ id }) => id);

it('devolve à fila a entrega que ficou de fora, e ela é enviada', async () => {
  const id = await createDelivery(minutesAgo(2));

  expect(await sweep(db, queue, log)).toBe(1);

  expect(await queuedIds()).toEqual([id]);
  const worker = createDeliveryWorker({ db, redisUrl, log, secretsKey, allowPrivate: true });
  await vi.waitFor(async () => {
    const { status } = await db.delivery.findUniqueOrThrow({ where: { id } });
    expect(status).toBe('delivered');
  }, 5000);
  await worker.close();
});

it('não mexe nas concluídas, nas futuras nem nas que acabaram de vencer', async () => {
  await createDelivery(null, 'delivered');
  await createDelivery(null, 'failed');
  await createDelivery(minutesAgo(-5));
  // Pode estar a caminho da fila neste momento.
  await createDelivery(minutesAgo(0.5));

  expect(await sweep(db, queue, log)).toBe(0);

  expect(await queuedIds()).toEqual([]);
});

it('começa pelas mais antigas', async () => {
  const newer = await createDelivery(minutesAgo(5));
  const older = await createDelivery(minutesAgo(90));

  await sweep(db, queue, log);

  // O waiting vem na ordem em que o worker vai pegar.
  expect((await redis.getWaiting()).map(({ id }) => id)).toEqual([older, newer]);
});

it('não duplica nem adianta a que já está na fila', async () => {
  const waiting = await createDelivery(minutesAgo(2));
  const delayed = await createDelivery(minutesAgo(2));
  await queue.add([waiting]);
  await redis.add('deliver', { deliveryId: delayed }, { jobId: delayed, delay: 60_000 });

  await sweep(db, queue, log);

  expect((await redis.getWaiting()).map(({ id }) => id)).toEqual([waiting]);
  expect((await redis.getDelayed()).map(({ id }) => id)).toEqual([delayed]);
});

it('varre ao começar e repete até ser parada', async () => {
  const first = await createDelivery(minutesAgo(2));
  const stop = startSweeping(db, queue, log, 50);
  await vi.waitFor(async () => expect(await queuedIds()).toEqual([first]), 2000);

  const second = await createDelivery(minutesAgo(2));
  await vi.waitFor(async () => expect(await queuedIds()).toContain(second), 2000);

  stop();
  await setTimeout(100);
  const third = await createDelivery(minutesAgo(2));
  await setTimeout(150);
  expect(await queuedIds()).not.toContain(third);
});

it('uma varredura que falha não impede a seguinte', async () => {
  const id = await createDelivery(minutesAgo(2));
  const add = vi.fn().mockRejectedValueOnce(new Error('falhou')).mockResolvedValue(undefined);

  const stop = startSweeping(db, { ...queue, add }, log, 50);

  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2), 2000);
  expect(add).toHaveBeenLastCalledWith([id]);
  stop();
});

it('com o Redis parado, espera por ele em vez de acumular pedidos', async () => {
  await createDelivery(minutesAgo(2));
  const add = vi.fn(() => new Promise<void>(() => {}));

  const stop = startSweeping(db, { ...queue, add }, log, 20);
  await vi.waitFor(() => expect(add).toHaveBeenCalled(), 2000);
  await setTimeout(200);

  expect(add).toHaveBeenCalledTimes(1);
  stop();
});
