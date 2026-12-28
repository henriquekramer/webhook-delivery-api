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
export const eventType = z
  .string()
  .max(100)
  .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/);

const eventTypes = z
  .array(eventType)
  .min(1)
  .max(50)
  .refine((types) => new Set(types).size === types.length, 'Event types must be unique');

// Sem exemplos, o Swagger preenche o corpo com textos aleatórios que passam na validação.
export const createEndpointBody = z.object({ url, eventTypes }).meta({
  examples: [{ url: 'https://transportadora.com/avisos', eventTypes: ['order.paid'] }],
});

export const updateEndpointBody = z
  .object({ url, eventTypes, active: z.boolean() })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Send at least one field to change')
  // Um campo só, para que executar o exemplo não troque a URL e os tipos do destino.
  .meta({ examples: [{ active: false }] });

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
