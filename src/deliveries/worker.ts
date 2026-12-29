import { DelayedError, Worker } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import { toLoggableError } from '../errors/loggable-error.ts';
import type { PrismaClient } from '../generated/client.ts';
import { deliver } from './deliver.ts';
import { logRedisError, QUEUE_NAME, type DeliveryJob } from './queue.ts';
import { finishesWithin } from './time-limit.ts';

const CONCURRENCY = 10;
/** Mais que os 10 segundos que um envio pode levar. */
const STOP_TIMEOUT_MS = 15_000;

type WorkerOptions = {
  db: PrismaClient;
  redisUrl: string;
  log: FastifyBaseLogger;
  /** Esperas entre as tentativas. Só os testes informam. */
  retryDelaysMs?: number[];
};

/** Tira entregas da fila e as envia, até dez ao mesmo tempo. As que falham voltam mais tarde. */
export function createDeliveryWorker({
  db,
  redisUrl,
  log,
  retryDelaysMs,
}: WorkerOptions): Worker<DeliveryJob> {
  const worker = new Worker<DeliveryJob>(
    QUEUE_NAME,
    async (job, token) => {
      const nextAttemptAt = await deliver(db, job.data.deliveryId, log, retryDelaysMs);
      if (!nextAttemptAt) return;

      // Guarda o mesmo job até a hora. O token prova que o lock dele é deste worker.
      await job.moveToDelayed(nextAttemptAt.getTime(), token);
      // Avisa o BullMQ que o job foi adiado, para não o dar por concluído nem por falho.
      throw new DelayedError();
    },
    { connection: { url: redisUrl }, concurrency: CONCURRENCY },
  );

  worker.on('error', (error) => logRedisError(log, error));
  // Falha do destino não chega aqui. É erro nosso, como o banco fora do ar.
  worker.on('failed', (job, error) =>
    log.error({ deliveryId: job?.data.deliveryId, err: toLoggableError(error) }, 'Erro no worker'),
  );

  return worker;
}

/**
 * Para de pegar entregas novas e espera as que estão em andamento. Com o Redis fora do ar, essa
 * espera não teria fim. Diz se o worker terminou dentro do limite.
 */
export function stopWorker(worker: Worker, limitMs = STOP_TIMEOUT_MS): Promise<boolean> {
  return finishesWithin(limitMs, worker.close());
}
