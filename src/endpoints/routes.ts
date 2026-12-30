import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { AppError } from '../errors/app-error.ts';
import type { Prisma, PrismaClient } from '../generated/client.ts';
import { isPrivateUrl } from './private-address.ts';
import {
  createdEndpointResponse,
  createEndpointBody,
  endpointParams,
  endpointResponse,
  updateEndpointBody,
} from './schemas.ts';
import { encryptSecret, generateSecret } from './secret.ts';

const tags = ['Destinos'];

/** O que as consultas buscam. Sem o segredo, que assim nem sai do banco. */
const publicFields = {
  id: true,
  url: true,
  eventTypes: true,
  active: true,
  createdAt: true,
} satisfies Prisma.EndpointSelect;

type PublicEndpoint = Prisma.EndpointGetPayload<{ select: typeof publicFields }>;

const toResponse = (endpoint: PublicEndpoint) => ({
  ...endpoint,
  createdAt: endpoint.createdAt.toISOString(),
});

/** Avisa cedo de um endereço que o envio recusaria. */
function assertPublic(url: string): void {
  if (!isPrivateUrl(url)) return;

  throw new AppError(400, 'VALIDATION_ERROR', 'Dados inválidos.', [
    { path: 'url', message: 'URL must not point to a private address' },
  ]);
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'Destino não encontrado.');

type EndpointRoutesOptions = { db: PrismaClient; secretsKey: Buffer; allowPrivate: boolean };

export const endpointRoutes: FastifyPluginAsyncZod<EndpointRoutesOptions> = async (
  app,
  { db, secretsKey, allowPrivate },
) => {
  app.post(
    '/endpoints',
    {
      schema: {
        tags,
        summary: 'Cadastra um destino e devolve o segredo, só desta vez',
        body: createEndpointBody,
        response: { 201: createdEndpointResponse },
      },
    },
    async (request, reply) => {
      if (!allowPrivate) assertPublic(request.body.url);

      const secret = generateSecret();
      const endpoint = await db.endpoint.create({
        data: {
          ...request.body,
          secret: encryptSecret(secret, secretsKey),
          applicationId: request.application.id,
        },
        select: publicFields,
      });

      return reply.code(201).send({ ...toResponse(endpoint), secret });
    },
  );

  app.get(
    '/endpoints',
    {
      schema: {
        tags,
        summary: 'Lista os destinos, do mais novo para o mais antigo',
        response: { 200: z.array(endpointResponse) },
      },
    },
    async (request) => {
      const endpoints = await db.endpoint.findMany({
        where: { applicationId: request.application.id },
        orderBy: { createdAt: 'desc' },
        select: publicFields,
      });

      return endpoints.map(toResponse);
    },
  );

  app.get(
    '/endpoints/:id',
    {
      schema: {
        tags,
        summary: 'Mostra um destino',
        params: endpointParams,
        response: { 200: endpointResponse },
      },
    },
    async (request) => {
      const endpoint = await db.endpoint.findUnique({
        where: { id: request.params.id, applicationId: request.application.id },
        select: publicFields,
      });

      if (!endpoint) throw notFound();

      return toResponse(endpoint);
    },
  );

  app.patch(
    '/endpoints/:id',
    {
      schema: {
        tags,
        summary: 'Edita, desativa ou reativa um destino',
        params: endpointParams,
        body: updateEndpointBody,
        response: { 200: endpointResponse },
      },
    },
    async (request) => {
      if (request.body.url && !allowPrivate) assertPublic(request.body.url);

      // Confere o dono e altera em um comando só. Volta uma lista, com um item ou nenhum.
      const [endpoint] = await db.endpoint.updateManyAndReturn({
        where: { id: request.params.id, applicationId: request.application.id },
        data: request.body,
        select: publicFields,
      });

      if (!endpoint) throw notFound();

      return toResponse(endpoint);
    },
  );
};
