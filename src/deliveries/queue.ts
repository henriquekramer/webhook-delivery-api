import { Queue } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import { finishesWithin } from './time-limit.ts';

export const QUEUE_NAME = 'deliveries';
const ENQUEUE_TIMEOUT_MS = 1000;
const CLOSE_TIMEOUT_MS = 1000;

/** Só o id: o conteúdo e o segredo ficam no banco. */
export type DeliveryJob = { deliveryId: string };

export type DeliveryQueue = {
  /** Espera o Redis confirmar, mesmo que ele demore a voltar. Ignora o que já está na fila. */
  add(deliveryIds: string[]): Promise<void>;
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

  const add = async (deliveryIds: string[]) => {
    await queue.addBulk(
      deliveryIds.map((deliveryId) => ({
        name: 'deliver',
        data: { deliveryId },
        // A mesma entrega não entra duas vezes na fila.
        opts: { jobId: deliveryId },
      })),
    );
  };

  return {
    add,

    async enqueue(deliveryIds) {
      if (deliveryIds.length === 0) return;

      const added = add(deliveryIds).catch((error: Error) => logRedisError(log, error));

      // Com o Redis fora do ar, o BullMQ guarda o pedido e o envia quando ele volta.
      // Quem chamou a API não espera por isso.
      const answered = await finishesWithin(ENQUEUE_TIMEOUT_MS, added);
      if (!answered) log.warn({ deliveryIds }, 'Redis não respondeu; entregas aguardando a fila');
    },

    async close() {
      // Com o Redis fora do ar, o close espera para sempre pelos pedidos sem resposta.
      const closed = await finishesWithin(CLOSE_TIMEOUT_MS, queue.close());
      // Desiste deles e solta a conexão. As entregas continuam no banco.
      if (!closed) await queue.disconnect();
    },
  };
}

/** Só a mensagem: o erro completo pode trazer o comando enviado, com a senha do Redis. */
export function logRedisError(log: FastifyBaseLogger, error: Error): void {
  log.error({ reason: error.message }, 'Falha na conexão com o Redis');
}
