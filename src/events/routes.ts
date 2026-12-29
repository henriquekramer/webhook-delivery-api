import { isDeepStrictEqual } from 'node:util';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { DeliveryQueue } from '../deliveries/queue.ts';
import { AppError } from '../errors/app-error.ts';
import { Prisma, type PrismaClient } from '../generated/client.ts';
import {
  createdEventResponse,
  createEventBody,
  createEventHeaders,
  eventParams,
  eventResponse,
} from './schemas.ts';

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
        headers: createEventHeaders,
        body: createEventBody,
        response: { 202: createdEventResponse },
      },
    },
    async (request, reply) => {
      const applicationId = request.application.id;
      const { type, data } = request.body;
      const idempotencyKey = request.headers['idempotency-key'];

      const endpoints = await db.endpoint.findMany({
        where: { applicationId, active: true, eventTypes: { has: type } },
        select: { id: true },
      });

      let event: EventWithDeliveries;
      try {
        // O create aninhado é uma transação: grava o evento com todas as entregas, ou nada.
        event = await db.event.create({
          data: {
            applicationId,
            type,
            data: data as Prisma.InputJsonObject,
            ...(idempotencyKey && { idempotencyKey }),
            deliveries: { create: endpoints.map(({ id }) => ({ endpointId: id })) },
          },
          select: eventFields,
        });
      } catch (error) {
        // Quem decide se a chave é nova é o banco: consultar antes falharia com dois pedidos juntos.
        if (!idempotencyKey || !isUniqueViolation(error)) throw error;

        const original = await findOriginal(db, applicationId, idempotencyKey, { type, data });
        return reply.code(202).send(toResponse(original));
      }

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

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** O evento que já usou a chave. Recusa se o pedido de agora for diferente do primeiro. */
async function findOriginal(
  db: PrismaClient,
  applicationId: string,
  idempotencyKey: string,
  sent: { type: string; data: unknown },
): Promise<EventWithDeliveries> {
  const { data, ...original } = await db.event.findUniqueOrThrow({
    where: { applicationId_idempotencyKey: { applicationId, idempotencyKey } },
    select: { ...eventFields, data: true },
  });

  // Passa pelo JSON para comparar com o que o banco devolve. A ordem dos campos não importa.
  const sentData: unknown = JSON.parse(JSON.stringify(sent.data));

  if (original.type !== sent.type || !isDeepStrictEqual(data, sentData)) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Esta Idempotency-Key já foi usada em um evento diferente.',
    );
  }

  return original;
}
