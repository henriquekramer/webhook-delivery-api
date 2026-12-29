import { setTimeout } from 'node:timers/promises';
import { Queue } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';

export const QUEUE_NAME = 'deliveries';
const ENQUEUE_TIMEOUT_MS = 1000;

/** Só o id: o conteúdo e o segredo ficam no banco. */
export type DeliveryJob = { deliveryId: string };

export type DeliveryQueue = {
  /** Nunca lança: a entrega já está no banco, então uma falha aqui só a atrasa. */
  enqueue(deliveryIds: string[]): Promise<void>;
  close(): Promise<void>;
};

export function createDeliveryQueue(redisUrl: string, log: FastifyBaseLogger): DeliveryQueue {
  const queue = new Queue<DeliveryJob>(QUEUE_NAME, {
    connection: { url: redisUrl },
    // Um job antigo com o mesmo id impediria a entrega de entrar na fila de novo.
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  queue.on('error', (error) => logRedisError(log, error));

  return {
    async enqueue(deliveryIds) {
      if (deliveryIds.length === 0) return;

      const added = queue
        .addBulk(
          deliveryIds.map((deliveryId) => ({
            name: 'deliver',
            data: { deliveryId },
            // A mesma entrega não entra duas vezes na fila.
            opts: { jobId: deliveryId },
          })),
        )
        .then(
          () => true,
          (error: Error) => {
            logRedisError(log, error);
            return true;
          },
        );

      // Com o Redis fora do ar, o BullMQ guarda o pedido e o envia quando ele volta.
      // Quem chamou a API não espera por isso.
      const timeout = setTimeout(ENQUEUE_TIMEOUT_MS, false, { ref: false });
      const answered = await Promise.race([added, timeout]);
      if (!answered) log.warn({ deliveryIds }, 'Redis não respondeu; entregas aguardando a fila');
    },

    close: () => queue.close(),
  };
}

/** Só a mensagem: o erro completo pode trazer o comando enviado, com a senha do Redis. */
export function logRedisError(log: FastifyBaseLogger, error: Error): void {
  log.error({ reason: error.message }, 'Falha na conexão com o Redis');
}
