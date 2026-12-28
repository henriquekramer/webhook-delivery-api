import { z } from 'zod';

const url = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  // O fetch recusa usuário e senha na URL, então toda entrega falharia.
  .refine((value) => {
    const parsed = URL.parse(value);
    return !parsed?.username && !parsed?.password;
  }, 'URL must not include credentials');

// Minúsculas, números e _, com ponto entre as partes: order.paid
const eventType = z
  .string()
  .max(100)
  .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/);

const eventTypes = z
  .array(eventType)
  .min(1)
  .max(50)
  .refine((types) => new Set(types).size === types.length, 'Event types must be unique');

export const createEndpointBody = z.object({ url, eventTypes });

export const endpointParams = z.object({ id: z.uuid() });

export const endpointResponse = z.object({
  id: z.uuid(),
  url: z.string(),
  eventTypes: z.array(z.string()),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
});

/** Só a criação devolve o segredo. */
export const createdEndpointResponse = endpointResponse.extend({ secret: z.string() });
