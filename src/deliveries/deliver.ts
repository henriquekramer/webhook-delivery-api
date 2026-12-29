import type { FastifyBaseLogger } from 'fastify';
import type { PrismaClient } from '../generated/client.ts';
import { send, type SendResult } from './send.ts';

/** Envia uma entrega pendente e grava o resultado. */
export async function deliver(
  db: PrismaClient,
  deliveryId: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const delivery = await db.delivery.findUnique({
    where: { id: deliveryId, status: 'pending' },
    select: {
      event: { select: { id: true, type: true, data: true, createdAt: true } },
      endpoint: { select: { url: true, secret: true, active: true } },
    },
  });
  // Já concluída por outra execução do mesmo job.
  if (!delivery) return;

  const { event, endpoint } = delivery;

  const result: SendResult = endpoint.active
    ? await send({
        url: endpoint.url,
        secret: endpoint.secret,
        id: event.id,
        body: JSON.stringify({
          type: event.type,
          timestamp: event.createdAt.toISOString(),
          data: event.data,
        }),
      })
    : { ok: false, status: null, error: 'ENDPOINT_DISABLED' };

  await db.delivery.update({
    where: { id: deliveryId },
    data: { status: result.ok ? 'delivered' : 'failed', finishedAt: new Date() },
  });

  log.info({ deliveryId, eventId: event.id, ...result }, 'Entrega concluída');
}
