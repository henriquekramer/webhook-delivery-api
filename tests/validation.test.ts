import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { buildTestApp } from './app.ts';

/** Rotas que só existem neste teste. */
const probeRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/probe/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ email: z.email(), kid: z.object({ n: z.int() }) }),
        response: { 200: z.object({ ok: z.boolean() }) },
      },
    },
    async (request) => ({ ok: true, secret: request.body.email }),
  );

  app.get(
    '/wrong-response',
    { schema: { response: { 200: z.object({ ok: z.boolean() }) } } },
    // Simula um bug: o TypeScript impediria este retorno sem o cast.
    async () => ({ ok: 'sim' as unknown as boolean }),
  );
};

const ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';
const VALID = { email: 'a@b.co', kid: { n: 1 } };

let app: FastifyInstance;

beforeEach(() => {
  app = buildTestApp();
  app.register(probeRoutes);
});

afterEach(() => app.close());

function post(payload?: object, id = ID) {
  return app.inject({ method: 'POST', url: `/probe/${id}`, ...(payload && { payload }) });
}

const paths = (details: { path: string }[]) => details.map((detail) => detail.path);

it('responde 400 com o caminho de cada campo inválido', async () => {
  const res = await post({ email: 'x', kid: { n: 'a' } });

  expect(res.statusCode).toBe(400);
  expect(res.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Dados inválidos.' });
  expect(paths(res.json().error.details)).toEqual(['email', 'kid.n']);
});

it('valida também os parâmetros da URL', async () => {
  const res = await post(VALID, 'nao-e-uuid');

  expect(res.statusCode).toBe(400);
  expect(paths(res.json().error.details)).toEqual(['id']);
});

it('responde 400 quando falta o corpo', async () => {
  const res = await post();

  expect(res.statusCode).toBe(400);
  expect(res.json().error.code).toBe('VALIDATION_ERROR');
  expect(paths(res.json().error.details)).toEqual(['']);
});

it('não envia campo que a resposta não declara', async () => {
  const res = await post(VALID);

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
});

it('resposta fora do formato declarado é erro nosso, não de quem chamou', async () => {
  const res = await app.inject({ method: 'GET', url: '/wrong-response' });

  expect(res.statusCode).toBe(500);
  expect(res.json()).toEqual({
    error: { code: 'INTERNAL_ERROR', message: 'Erro interno do servidor.' },
  });
});
