import { z } from 'zod';
import { eventType } from '../endpoints/schemas.ts';

export const createEventBody = z
  .object({ type: eventType, data: z.record(z.string(), z.unknown()) })
  .meta({ examples: [{ type: 'order.paid', data: { orderId: 42 } }] });

/** O Node entrega os nomes dos cabeçalhos em minúsculas. */
export const createEventHeaders = z.object({
  'idempotency-key': z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Identifica o evento. Repetir a chave devolve o original, sem criar outro.'),
});

export const eventParams = z.object({ id: z.uuid() });

/** A criação não devolve o conteúdo, que quem chamou acabou de enviar. */
export const createdEventResponse = z.object({
  id: z.uuid(),
  type: z.string(),
  createdAt: z.iso.datetime(),
  deliveries: z.array(
    z.object({
      id: z.uuid(),
      endpointId: z.uuid(),
      status: z.enum(['pending', 'delivered', 'failed']),
      finishedAt: z.iso.datetime().nullable(),
      nextAttemptAt: z.iso.datetime().nullable(),
    }),
  ),
});

export const eventResponse = createdEventResponse.extend({
  data: z.record(z.string(), z.unknown()),
});
