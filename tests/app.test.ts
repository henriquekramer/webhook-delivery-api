import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildTestApp } from './app.ts';

let app: FastifyInstance;

beforeEach(() => {
  app = buildTestApp();
});

afterEach(() => app.close());

it('GET /health responde ok', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok' });
});

it('rota inexistente responde 404', async () => {
  const res = await app.inject({ method: 'GET', url: '/nao-existe' });

  expect(res.statusCode).toBe(404);
});
