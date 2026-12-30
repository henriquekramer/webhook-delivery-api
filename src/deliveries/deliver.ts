import type { FastifyBaseLogger } from 'fastify';
import { decryptSecret } from '../endpoints/secret.ts';
import type { PrismaClient } from '../generated/client.ts';
import type { EndpointLimiter } from './endpoint-limit.ts';
import { send, type SendResult } from './send.ts';

const MINUTE_MS = 60_000;

/** Espera depois de cada falha. Quando a lista acaba, a entrega falhou: são cinco tentativas. */
const RETRY_DELAYS_MS = [1 * MINUTE_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 120 * MINUTE_MS];

const ENDPOINT_DISABLED: SendResult = {
  ok: false,
  status: null,
  error: 'ENDPOINT_DISABLED',
  durationMs: 0,
};

export type DeliverOptions = {
  /** Decifra o segredo do destino, para assinar. */
  secretsKey: Buffer;
  /** Pede a vez para enviar, para não sobrecarregar o destino. Sem ele, não há limite. */
  reserve?: EndpointLimiter['reserve'];
  /** Permite destinos na rede interna. */
  allowPrivate?: boolean;
  /** Esperas entre as tentativas. Só os testes informam. */
  retryDelaysMs?: number[];
};

/**
 * Tenta enviar uma entrega pendente e grava o resultado.
 * Devolve quando tentar de novo, ou `null` se não há mais o que fazer.
 */
export async function deliver(
  db: PrismaClient,
  deliveryId: string,
  log: FastifyBaseLogger,
  { secretsKey, reserve, allowPrivate = false, retryDelaysMs = RETRY_DELAYS_MS }: DeliverOptions,
): Promise<Date | null> {
  const delivery = await db.delivery.findUnique({
    where: { id: deliveryId, status: 'pending' },
    select: {
      nextAttemptAt: true,
      cycleAttempts: true,
      _count: { select: { attempts: true } },
      event: { select: { id: true, type: true, data: true, createdAt: true } },
      endpoint: { select: { id: true, url: true, secret: true, active: true } },
    },
  });
  // Já concluída por outra execução do mesmo job.
  if (!delivery) return null;

  const { event, endpoint } = delivery;
  const now = new Date();

  // O worker caiu depois de gravar a tentativa e antes de adiar o job: ainda não é a hora.
  if (delivery.nextAttemptAt && delivery.nextAttemptAt > now) return delivery.nextAttemptAt;

  // Nada foi enviado, então o banco não muda: só o job espera a vez.
  const slot = endpoint.active ? await reserve?.(endpoint.id) : null;
  if (slot) return slot;

  const attemptedAt = new Date();

  const result = endpoint.active
    ? await send(
        {
          url: endpoint.url,
          // Se falhar, o erro é nosso, e não do destino: a tentativa não é gasta.
          secret: decryptSecret(endpoint.secret, secretsKey),
          id: event.id,
          body: JSON.stringify({
            type: event.type,
            timestamp: event.createdAt.toISOString(),
            data: event.data,
          }),
        },
        { allowPrivate },
      )
    : ENDPOINT_DISABLED;

  const number = delivery._count.attempts + 1;
  const canRetry = !result.ok && endpoint.active;
  const delay = canRetry ? retryDelaysMs[delivery.cycleAttempts] : undefined;
  const nextAttemptAt = delay === undefined ? null : new Date(Date.now() + delay);

  // O create aninhado é uma transação: a tentativa e a situação da entrega mudam juntas.
  await db.delivery.update({
    where: { id: deliveryId, status: 'pending' },
    data: {
      ...(!nextAttemptAt && {
        status: result.ok ? 'delivered' : 'failed',
        finishedAt: new Date(),
      }),
      nextAttemptAt,
      cycleAttempts: { increment: 1 },
      attempts: {
        create: {
          number,
          responseStatus: result.status,
          error: result.error,
          durationMs: result.durationMs,
          attemptedAt,
        },
      },
    },
  });

  log.info(
    { deliveryId, eventId: event.id, attempt: number, ...result, nextAttemptAt },
    nextAttemptAt ? 'Tentativa falhou; próxima marcada' : 'Entrega concluída',
  );

  return nextAttemptAt;
}
