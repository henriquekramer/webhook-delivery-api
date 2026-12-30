import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.ts';

const MAX_PER_MINUTE = 600;

export type RequestLimitOptions = {
  /** Guarda os contadores, para valerem em todas as cópias da API. Sem ele, ficam na memória. */
  redis?: Redis;
  /** Só os testes informam. */
  maxPerMinute?: number;
};

/** Limita as requisições de cada aplicação. Precisa vir depois do `requireApiKey`. */
export function limitRequests(
  scope: FastifyInstance,
  { redis, maxPerMinute = MAX_PER_MINUTE }: RequestLimitOptions,
): void {
  scope.register(rateLimit, {
    max: maxPerMinute,
    timeWindow: 60_000,
    keyGenerator: (request) => request.application.id,
    ...(redis && { redis, nameSpace: 'requests:' }),
    // Com o Redis fora do ar, é melhor atender sem limite do que não atender.
    skipOnError: true,
    // O plugin acrescenta o Retry-After, com os segundos que faltam.
    errorResponseBuilder: () =>
      new AppError(429, 'RATE_LIMITED', 'Limite de requisições atingido. Aguarde e repita.'),
  });
}
