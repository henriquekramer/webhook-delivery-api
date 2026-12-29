import { z } from 'zod';

const deliveryStatus = z.enum(['pending', 'delivered', 'failed']);

export const listDeliveriesQuery = z.object({
  status: deliveryStatus.optional(),
  endpointId: z.uuid().optional(),
  // Na URL tudo é texto; o coerce converte antes de validar.
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.uuid().optional().describe('O nextCursor da página anterior'),
});

export const deliveryParams = z.object({ id: z.uuid() });

export const deliveryResponse = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  endpointId: z.uuid(),
  status: deliveryStatus,
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  nextAttemptAt: z.iso.datetime().nullable(),
});

export const deliveryListResponse = z.object({
  items: z.array(deliveryResponse),
  nextCursor: z.uuid().nullable().describe('Nulo na última página'),
});

export const deliveryDetailResponse = deliveryResponse.extend({
  attempts: z.array(
    z.object({
      number: z.number().int(),
      responseStatus: z.number().int().nullable(),
      error: z.string().nullable(),
      durationMs: z.number().int(),
      attemptedAt: z.iso.datetime(),
    }),
  ),
});
