import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import { limitRequests, type RequestLimitOptions } from './auth/limit-requests.ts';
import { requireApiKey } from './auth/require-api-key.ts';
import type { DeliveryQueue } from './deliveries/queue.ts';
import { deliveryRoutes } from './deliveries/routes.ts';
import { registerDocs } from './docs.ts';
import { endpointRoutes } from './endpoints/routes.ts';
import { AppError } from './errors/app-error.ts';
import { toErrorResponse } from './errors/error-response.ts';
import { toLoggableError } from './errors/loggable-error.ts';
import { eventRoutes } from './events/routes.ts';
import type { PrismaClient } from './generated/client.ts';
import { healthRoutes } from './health/routes.ts';

export type BuildAppOptions = RequestLimitOptions & {
  db: PrismaClient;
  queue: DeliveryQueue;
  /** Sem ele, a API não registra nada, como na maioria dos testes. */
  log?: FastifyBaseLogger;
  /** Cifra os segredos dos destinos no banco. */
  secretsKey: Buffer;
  /** Aceita destinos na rede interna. Só em desenvolvimento e nos testes. */
  allowPrivate?: boolean;
};

/** Monta a API sem abrir porta. Cada chamada devolve uma instância nova. */
export function buildApp({
  db,
  queue,
  log,
  secretsKey,
  allowPrivate = false,
  ...requestLimit
}: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    ...(log && { loggerInstance: log }),
    // Uma URL malformada falha antes das rotas e não passa pelo setErrorHandler.
    frameworkErrors: handleError,
  });

  // Por padrão, o Fastify valida com JSON Schema; assim ele passa a usar o Zod.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler(handleError);
  app.setNotFoundHandler((request, reply) =>
    handleError(new AppError(404, 'NOT_FOUND', 'Rota não encontrada.'), request, reply),
  );

  registerDocs(app);
  app.register(healthRoutes);

  // Tudo o que for registrado aqui dentro exige a API key.
  app.register(async (scope) => {
    requireApiKey(scope, db);
    limitRequests(scope, requestLimit);
    scope.register(endpointRoutes, { db, secretsKey, allowPrivate });
    scope.register(eventRoutes, { db, queue });
    scope.register(deliveryRoutes, { db, queue });
  });

  return app;
}

function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const { status, body } = toErrorResponse(error);

  if (status >= 500) request.log.error(toLoggableError(error));

  reply.code(status).send(body);
}
