import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { DeliveryQueue } from '../deliveries/queue.ts';
import { AppError } from '../errors/app-error.ts';
import type { Prisma, PrismaClient } from '../generated/client.ts';
import { createdEventResponse, createEventBody, eventParams, eventResponse } from './schemas.ts';

const tags = ['Eventos'];
const BODY_LIMIT = 256 * 1024;

const eventFields = {
  id: true,
  type: true,
  createdAt: true,
  deliveries: {
    select: { id: true, endpointId: true, status: true, finishedAt: true, nextAttemptAt: true },
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.EventSelect;

type EventWithDeliveries = Prisma.EventGetPayload<{ select: typeof eventFields }>;

const toResponse = (event: EventWithDeliveries) => ({
  ...event,
  createdAt: event.createdAt.toISOString(),
  deliveries: event.deliveries.map((delivery) => ({
    ...delivery,
    finishedAt: delivery.finishedAt?.toISOString() ?? null,
    nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
  })),
});

type EventRoutesOptions = { db: PrismaClient; queue: DeliveryQueue };

export const eventRoutes: FastifyPluginAsyncZod<EventRoutesOptions> = async (
  app,
  { db, queue },
) => {
  app.post(
    '/events',
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        tags,
        summary: 'Recebe um evento e cria uma entrega para cada destino que escuta o tipo',
        body: createEventBody,
        response: { 202: createdEventResponse },
      },
    },
    async (request, reply) => {
      const applicationId = request.application.id;
      const { type, data } = request.body;

      const endpoints = await db.endpoint.findMany({
        where: { applicationId, active: true, eventTypes: { has: type } },
        select: { id: true },
      });

      // O create aninhado é uma transação: grava o evento com todas as entregas, ou nada.
      const event = await db.event.create({
        data: {
          applicationId,
          type,
          data: data as Prisma.InputJsonObject,
          deliveries: { create: endpoints.map(({ id }) => ({ endpointId: id })) },
        },
        select: eventFields,
      });

      // Só depois de gravar: antes, o worker poderia procurar uma entrega que não existe.
      await queue.enqueue(event.deliveries.map(({ id }) => id));

      return reply.code(202).send(toResponse(event));
    },
  );

  app.get(
    '/events/:id',
    {
      schema: {
        tags,
        summary: 'Mostra um evento e a situação de cada entrega',
        params: eventParams,
        response: { 200: eventResponse },
      },
    },
    async (request) => {
      const event = await db.event.findUnique({
        where: { id: request.params.id, applicationId: request.application.id },
        select: { ...eventFields, data: true },
      });

      if (!event) throw new AppError(404, 'NOT_FOUND', 'Evento não encontrado.');

      // O banco aceita qualquer JSON, mas o POST só grava objetos.
      return { ...toResponse(event), data: event.data as Prisma.JsonObject };
    },
  );
};
