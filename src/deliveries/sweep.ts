import { setTimeout } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { PrismaClient } from '../generated/client.ts';
import type { DeliveryQueue } from './queue.ts';

const MINUTE_MS = 60_000;
const LIMIT = 1000;

/**
 * Devolve à fila as entregas que já deviam ter saído, como as que o Redis perdeu.
 * Diz quantas encontrou. As que já estavam na fila continuam como estavam.
 */
export async function sweep(
  db: PrismaClient,
  queue: DeliveryQueue,
  log: FastifyBaseLogger,
): Promise<number> {
  const overdue = await db.delivery.findMany({
    // Um minuto de folga: a que acabou de vencer deve estar a caminho.
    where: { status: 'pending', nextAttemptAt: { lt: new Date(Date.now() - MINUTE_MS) } },
    select: { id: true },
    orderBy: { nextAttemptAt: 'asc' },
    take: LIMIT,
  });
  if (overdue.length === 0) return 0;

  await queue.add(overdue.map(({ id }) => id));
  log.info({ count: overdue.length }, 'Entregas atrasadas postas na fila');

  return overdue.length;
}

/** Varre agora e depois a cada intervalo. Devolve a função que para. */
export function startSweeping(
  db: PrismaClient,
  queue: DeliveryQueue,
  log: FastifyBaseLogger,
  intervalMs = MINUTE_MS,
): () => void {
  const stopping = new AbortController();
  const { signal } = stopping;

  const run = async () => {
    while (!signal.aborted) {
      try {
        // Com o Redis fora do ar, fica aqui até ele voltar, sem acumular pedidos.
        await sweep(db, queue, log);
      } catch (error) {
        // Só a mensagem: o erro do Redis pode trazer o comando enviado, com a senha.
        const reason = error instanceof Error ? error.message : String(error);
        if (!signal.aborted) log.error({ reason }, 'Falha na varredura');
      }

      // O abort interrompe a espera lançando um erro, e o laço termina.
      await setTimeout(intervalMs, undefined, { signal }).catch(() => {});
    }
  };
  void run();

  return () => stopping.abort();
}
