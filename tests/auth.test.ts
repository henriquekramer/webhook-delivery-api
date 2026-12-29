import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { createApplication } from '../src/auth/applications.ts';
import { requireApiKey } from '../src/auth/require-api-key.ts';
import { buildTestApp } from './app.ts';
import { db } from './db.ts';

let app: FastifyInstance;
let logs: string;

beforeEach(() => {
  logs = '';
  const stream = new Writable({
    write(line, _encoding, done) {
      logs += line;
      done();
    },
  });

  app = buildTestApp({ log: pino(stream) });

  // Escopo que só existe neste teste.
  app.register(async (scope) => {
    requireApiKey(scope, db);
    scope.get('/whoami', async (request) => ({ name: request.application.name }));
    scope.post('/orders', { schema: { body: z.object({ id: z.int() }) } }, async () => ({}));
  });
});

afterEach(() => app.close());

function get(authorization?: string) {
  return app.inject({
    method: 'GET',
    url: '/whoami',
    ...(authorization !== undefined && { headers: { authorization } }),
  });
}

it.each([
  ['sem cabeçalho', undefined],
  ['sem Bearer', 'whk_abc'],
  ['outro esquema', 'Basic abc'],
  ['Bearer sem chave', 'Bearer '],
  ['chave desconhecida', 'Bearer whk_desconhecida'],
])('recusa %s', async (_name, authorization) => {
  const res = await get(authorization);

  expect(res.statusCode).toBe(401);
  expect(res.headers['www-authenticate']).toBe('Bearer');
  expect(res.json().error).toEqual({
    code: 'UNAUTHORIZED',
    message: 'API key ausente ou inválida.',
  });
});

it('identifica a aplicação pela chave', async () => {
  await createApplication(db, 'Outra');
  const { apiKey } = await createApplication(db, 'Loja');

  const res = await get(`Bearer ${apiKey}`);

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ name: 'Loja' });
});

it('não aceita o hash no lugar da chave', async () => {
  const { id } = await createApplication(db, 'Loja');
  const { apiKeyHash } = await db.application.findUniqueOrThrow({ where: { id } });

  expect((await get(`Bearer ${apiKeyHash}`)).statusCode).toBe(401);
});

it('confere a chave antes de validar o corpo', async () => {
  const res = await app.inject({ method: 'POST', url: '/orders', payload: { id: 'errado' } });

  expect(res.statusCode).toBe(401);
});

it.each(['/health', '/docs', '/docs/json'])('%s continua aberta', async (url) => {
  expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
});

it('não escreve a chave no log', async () => {
  const { apiKey } = await createApplication(db, 'Loja');

  await get(`Bearer ${apiKey}`);
  await get('Bearer whk_desconhecida');

  expect(logs).toContain('/whoami');
  expect(logs).not.toContain(apiKey);
  expect(logs).not.toContain('whk_desconhecida');
});
