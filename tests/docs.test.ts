import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildTestApp } from './app.ts';

let app: FastifyInstance;

beforeEach(() => {
  app = buildTestApp();
});

afterEach(() => app.close());

it('GET /docs abre a página', async () => {
  const res = await app.inject({ method: 'GET', url: '/docs' });

  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toContain('text/html');
});

it('GET /docs/json descreve as rotas a partir dos schemas', async () => {
  const res = await app.inject({ method: 'GET', url: '/docs/json' });

  expect(res.statusCode).toBe(200);
  expect(res.json().info.title).toBe('Webhook Delivery API');
  expect(Object.keys(res.json().paths)).toContain('/health');
  expect(
    res.json().paths['/health'].get.responses['200'].content['application/json'].schema,
  ).toMatchObject({ type: 'object', required: ['status'] });
});
