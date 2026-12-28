import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildTestApp } from './app.ts';

let app: FastifyInstance;
let logs: { level: number; err?: { message: string } }[];

const ERROR_LEVEL = 50;

beforeEach(() => {
  logs = [];
  const stream = new Writable({
    write(line, _encoding, done) {
      logs.push(JSON.parse(line.toString()));
      done();
    },
  });

  app = buildTestApp({ logger: { stream } });
  app.post('/echo', async (request) => request.body);
  app.get('/boom', async () => {
    throw new Error('senha do banco');
  });
});

afterEach(() => app.close());

it('rota inexistente', async () => {
  const res = await app.inject({ method: 'GET', url: '/nao-existe' });

  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } });
});

it('JSON malformado', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/echo',
    headers: { 'content-type': 'application/json' },
    payload: '{"a":',
  });

  expect(res.statusCode).toBe(400);
  expect(res.json().error.code).toBe('INVALID_JSON');
});

it('URL malformada', async () => {
  const res = await app.inject({ method: 'GET', url: '/%zz' });

  expect(res.statusCode).toBe(400);
  expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Requisição inválida.' } });
});

it('erro inesperado vai completo para o log, e não para a resposta', async () => {
  const res = await app.inject({ method: 'GET', url: '/boom' });

  expect(res.statusCode).toBe(500);
  expect(res.body).not.toContain('senha do banco');
  expect(logs.filter((log) => log.level === ERROR_LEVEL).map((log) => log.err?.message)).toEqual([
    'senha do banco',
  ]);
});

it('erro de quem chamou não vai para o log como erro', async () => {
  await app.inject({ method: 'GET', url: '/nao-existe' });

  expect(logs.filter((log) => log.level >= ERROR_LEVEL)).toEqual([]);
});
