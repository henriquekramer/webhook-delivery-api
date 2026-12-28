import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors/app-error.ts';
import type { PrismaClient } from '../generated/client.ts';
import { hashApiKey } from './api-key.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Quem está chamando. Só existe nas rotas de um escopo com `requireApiKey`. */
    application: { id: string; name: string };
  }
}

/** Exige a API key em todas as rotas do escopo, e só nelas. */
export function requireApiKey(scope: FastifyInstance, db: PrismaClient): void {
  scope.decorateRequest('application');

  // onRequest roda antes de ler o corpo: sem chave, nem gastamos esse trabalho.
  scope.addHook('onRequest', async (request, reply) => {
    const key = readBearer(request.headers.authorization);

    const application =
      key &&
      (await db.application.findUnique({
        where: { apiKeyHash: hashApiKey(key) },
        select: { id: true, name: true },
      }));

    if (!application) {
      reply.header('www-authenticate', 'Bearer');
      // A mesma resposta para todos os casos, para não ajudar quem tenta adivinhar.
      throw new AppError(401, 'UNAUTHORIZED', 'API key ausente ou inválida.');
    }

    request.application = application;
  });
}

function readBearer(header: string | undefined): string | undefined {
  return header?.match(/^Bearer (\S+)$/i)?.[1];
}
