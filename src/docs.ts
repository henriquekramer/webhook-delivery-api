import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { jsonSchemaTransform } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';

/** Precisa vir antes das rotas: o Swagger só enxerga as que forem registradas depois dele. */
export function registerDocs(app: FastifyInstance): void {
  app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Webhook Delivery API',
        description:
          'Recebe eventos e os entrega por webhook, com novas tentativas, assinatura e histórico.',
        version: '1.0.0',
      },
      components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } } },
      // Vale para todas as rotas; as abertas declaram `security: []`.
      security: [{ apiKey: [] }],
    },
    // Converte os schemas do Zod para o formato do OpenAPI.
    transform: jsonSchemaTransform,
  });

  app.register(swaggerUi, { routePrefix: '/docs' });
}
