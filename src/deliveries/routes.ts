import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { AppError } from '../errors/app-error.ts';
import type { Prisma, PrismaClient } from '../generated/client.ts';
import type { DeliveryQueue } from './queue.ts';
import {
  deliveryDetailResponse,
  deliveryListResponse,
  deliveryParams,
  deliveryResponse,
  listDeliveriesQuery,
} from './schemas.ts';

const tags = ['Entregas'];

const deliveryFields = {
  id: true,
  eventId: true,
  endpointId: true,
  status: true,
  createdAt: true,
  finishedAt: true,
  nextAttemptAt: true,
} satisfies Prisma.DeliverySelect;

const attemptFields = {
  number: true,
  responseStatus: true,
  error: true,
  durationMs: true,
  attemptedAt: true,
} satisfies Prisma.DeliveryAttemptSelect;

type DeliveryFields = Prisma.DeliveryGetPayload<{ select: typeof deliveryFields }>;

const toResponse = (delivery: DeliveryFields) => ({
  ...delivery,
  createdAt: delivery.createdAt.toISOString(),
  finishedAt: delivery.finishedAt?.toISOString() ?? null,
  nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
});

const notFound = () => new AppError(404, 'NOT_FOUND', 'Entrega não encontrada.');
const notFailed = () =>
  new AppError(409, 'DELIVERY_NOT_FAILED', 'Só uma entrega que falhou pode ser reenviada.');
const endpointDisabled = () =>
  new AppError(409, 'ENDPOINT_DISABLED', 'O destino está desativado. Reative-o antes de reenviar.');

type DeliveryRoutesOptions = { db: PrismaClient; queue: DeliveryQueue };

export const deliveryRoutes: FastifyPluginAsyncZod<DeliveryRoutesOptions> = async (
  app,
  { db, queue },
) => {
  app.get(
    '/deliveries',
    {
      schema: {
        tags,
        summary: 'Lista as entregas, da mais nova para a mais antiga',
        querystring: listDeliveriesQuery,
        response: { 200: deliveryListResponse },
      },
    },
    async (request) => {
      const { status, endpointId, limit, cursor } = request.query;

      const deliveries = await db.delivery.findMany({
        where: {
          // A entrega não guarda a aplicação; quem guarda é o evento.
          event: { applicationId: request.application.id },
          ...(status && { status }),
          ...(endpointId && { endpointId }),
          ...(cursor && { id: { lt: cursor } }),
        },
        // O UUID v7 começa pela hora da criação, então a ordem do id é a do tempo.
        orderBy: { id: 'desc' },
        // Uma a mais, só para saber se há outra página.
        take: limit + 1,
        select: deliveryFields,
      });

      const items = deliveries.slice(0, limit);
      const nextCursor = deliveries.length > limit ? items.at(-1)!.id : null;

      return { items: items.map(toResponse), nextCursor };
    },
  );

  app.get(
    '/deliveries/:id',
    {
      schema: {
        tags,
        summary: 'Mostra uma entrega e o histórico de tentativas',
        params: deliveryParams,
        response: { 200: deliveryDetailResponse },
      },
    },
    async (request) => {
      const delivery = await db.delivery.findUnique({
        where: { id: request.params.id, event: { applicationId: request.application.id } },
        select: {
          ...deliveryFields,
          attempts: { select: attemptFields, orderBy: { number: 'asc' } },
        },
      });

      if (!delivery) throw notFound();

      return {
        ...toResponse(delivery),
        attempts: delivery.attempts.map((attempt) => ({
          ...attempt,
          attemptedAt: attempt.attemptedAt.toISOString(),
        })),
      };
    },
  );

  app.post(
    '/deliveries/:id/retry',
    {
      schema: {
        tags,
        summary: 'Reenvia uma entrega que falhou, com cinco novas tentativas',
        params: deliveryParams,
        response: { 202: deliveryResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const event = { applicationId: request.application.id };

      const delivery = await db.delivery.findUnique({
        where: { id, event },
        select: { status: true, endpoint: { select: { active: true } } },
      });

      if (!delivery) throw notFound();
      if (delivery.status !== 'failed') throw notFailed();
      if (!delivery.endpoint.active) throw endpointDisabled();

      // Exige `failed` de novo: outro pedido pode ter passado entre a consulta e aqui.
      const [retried] = await db.delivery.updateManyAndReturn({
        where: { id, status: 'failed', event },
        data: { status: 'pending', cycleAttempts: 0, nextAttemptAt: new Date(), finishedAt: null },
        select: deliveryFields,
      });

      if (!retried) throw notFailed();

      await queue.enqueue([id]);

      return reply.code(202).send(toResponse(retried));
    },
  );
};
