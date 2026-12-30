import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { logRedisError } from './queue.ts';

const MAX_PER_SECOND = 10;
const SECOND_MS = 1000;

export type EndpointLimiter = {
  /** Pede a vez para enviar a um destino. Devolve quando tentar, ou `null` se pode ser agora. */
  reserve(endpointId: string): Promise<Date | null>;
};

/** Limita os envios a cada destino, somando os de todos os workers. */
export function createEndpointLimiter(redis: Redis, log: FastifyBaseLogger): EndpointLimiter {
  /** Quantos já pediram a vez neste segundo, contando com este. */
  const count = async (endpointId: string, second: number): Promise<number> => {
    const key = `sends:${endpointId}:${second}`;
    // Juntos, para o contador nunca ficar no Redis sem prazo para sumir.
    const results = await redis
      .multi()
      .incr(key)
      .pexpire(key, 2 * SECOND_MS)
      .exec();

    const [error, position] = results![0]!;
    if (error) throw error;
    return position as number;
  };

  return {
    async reserve(endpointId) {
      const second = Math.floor(Date.now() / SECOND_MS);

      try {
        const position = await count(endpointId, second);
        // Os 10 primeiros saem agora, os 10 seguintes no próximo segundo, e assim por diante.
        // Se todos voltassem no próximo, a disputa se repetiria a cada segundo.
        const wait = Math.floor((position - 1) / MAX_PER_SECOND);

        return wait === 0 ? null : new Date((second + wait) * SECOND_MS);
      } catch (error) {
        // Sem o contador, é melhor enviar sem limite do que não enviar.
        logRedisError(log, error as Error);
        return null;
      }
    },
  };
}
