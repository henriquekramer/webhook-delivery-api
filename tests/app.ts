import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from '../src/app.ts';
import { createApplication } from '../src/auth/applications.ts';
import type { DeliveryQueue } from '../src/deliveries/queue.ts';
import { db } from './db.ts';
import { secretsKey } from './secrets-key.ts';

// A maioria dos testes não precisa do Redis: as entregas ficam em `pending`.
const noQueue: DeliveryQueue = {
  add: async () => {},
  enqueue: async () => {},
  close: async () => {},
};

/** A API com o banco dos testes. Aceita endereços internos: os destinos ficam nesta máquina. */
export function buildTestApp(options: Partial<BuildAppOptions> = {}) {
  return buildApp({ db, queue: noQueue, secretsKey, allowPrivate: true, ...options });
}

export type Client = Awaited<ReturnType<typeof createClient>>;

/** Uma aplicação nova e as chamadas feitas com a chave dela. */
export async function createClient(app: FastifyInstance, name: string) {
  const { id, apiKey } = await createApplication(db, name);
  const headers = { authorization: `Bearer ${apiKey}` };

  return {
    id,
    headers,
    get: (url: string) => app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload?: object, extra: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url,
        headers: { ...headers, ...extra },
        ...(payload && { payload }),
      }),
    patch: (url: string, payload: object) => app.inject({ method: 'PATCH', url, headers, payload }),
  };
}
