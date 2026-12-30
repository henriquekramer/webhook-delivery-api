import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';
import { logRedisError } from './deliveries/queue.ts';

const TIMEOUT_MS = 500;

/**
 * Conexão dos contadores. Ao contrário da fila, um comando que não pode ser atendido falha na
 * hora: contar mais tarde não serve para nada, e quem chamou a API está esperando.
 */
export function createRedis(url: string, log: FastifyBaseLogger): Redis {
  const redis = new Redis(url, {
    // Sem conexão, o comando falha em vez de esperar o Redis voltar.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: TIMEOUT_MS,
    // Conectado, mas sem resposta.
    commandTimeout: TIMEOUT_MS,
  });
  redis.on('error', (error) => logRedisError(log, error));

  return redis;
}
