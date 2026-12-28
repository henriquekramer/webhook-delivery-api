import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { registerDocs } from './docs.ts';
import { AppError } from './errors/app-error.ts';
import { toErrorResponse } from './errors/error-response.ts';
import { healthRoutes } from './health/routes.ts';

/** Monta a API sem abrir porta. Cada chamada devolve uma instância nova. */
export function buildApp(options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    ...options,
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

  return app;
}

function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const { status, body } = toErrorResponse(error);

  if (status >= 500) request.log.error(error);

  reply.code(status).send(body);
}
