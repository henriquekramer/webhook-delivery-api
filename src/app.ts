import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { AppError } from './errors/app-error.ts';
import { toErrorResponse } from './errors/error-response.ts';

/** Monta a API sem abrir porta. Cada chamada devolve uma instância nova. */
export function buildApp(options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    ...options,
    // Uma URL malformada falha antes das rotas e não passa pelo setErrorHandler.
    frameworkErrors: handleError,
  });

  app.setErrorHandler(handleError);
  app.setNotFoundHandler((request, reply) =>
    handleError(new AppError(404, 'NOT_FOUND', 'Rota não encontrada.'), request, reply),
  );

  app.get('/health', async () => ({ status: 'ok' }));

  return app;
}

function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const { status, body } = toErrorResponse(error);

  if (status >= 500) request.log.error(error);

  reply.code(status).send(body);
}
