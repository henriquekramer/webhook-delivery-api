import { Worker } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import { toLoggableError } from '../errors/loggable-error.ts';
import type { PrismaClient } from '../generated/client.ts';
import { deliver } from './deliver.ts';
import { logRedisError, QUEUE_NAME, type DeliveryJob } from './queue.ts';

const CONCURRENCY = 10;

type WorkerOptions = { db: PrismaClient; redisUrl: string; log: FastifyBaseLogger };

/** Tira entregas da fila e as envia, até dez ao mesmo tempo. */
export function createDeliveryWorker({ db, redisUrl, log }: WorkerOptions): Worker<DeliveryJob> {
  const worker = new Worker<DeliveryJob>(
    QUEUE_NAME,
    (job) => deliver(db, job.data.deliveryId, log),
    { connection: { url: redisUrl }, concurrency: CONCURRENCY },
  );

  worker.on('error', (error) => logRedisError(log, error));
  // Falha do destino não chega aqui. É erro nosso, como o banco fora do ar.
  worker.on('failed', (job, error) =>
    log.error({ deliveryId: job?.data.deliveryId, err: toLoggableError(error) }, 'Erro no worker'),
  );

  return worker;
}
