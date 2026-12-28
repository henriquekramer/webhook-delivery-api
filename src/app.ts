import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';

/** Monta a API sem abrir porta. Cada chamada devolve uma instância nova. */
export function buildApp(options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(options);

  app.get('/health', async () => ({ status: 'ok' }));

  return app;
}
