import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createEndpointBody, updateEndpointBody } from '../src/endpoints/schemas.ts';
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

it('pede a API key em tudo, menos nas rotas abertas', async () => {
  const docs = (await app.inject({ method: 'GET', url: '/docs/json' })).json();

  expect(docs.components.securitySchemes.apiKey).toMatchObject({ type: 'http', scheme: 'bearer' });
  expect(docs.security).toEqual([{ apiKey: [] }]);
  expect(docs.paths['/health'].get.security).toEqual([]);
  expect(docs.paths['/endpoints'].get).not.toHaveProperty('security');
});

it('traz exemplos que a própria API aceita', async () => {
  const { paths } = (await app.inject({ method: 'GET', url: '/docs/json' })).json();
  const example = (path: string, method: string) =>
    paths[path][method].requestBody.content['application/json'].example;

  expect(createEndpointBody.parse(example('/endpoints', 'post'))).toEqual({
    url: 'https://transportadora.com/avisos',
    eventTypes: ['order.paid'],
  });
  // Só um campo: executar o exemplo sem editar não troca a URL nem os tipos do destino.
  expect(updateEndpointBody.parse(example('/endpoints/{id}', 'patch'))).toEqual({ active: false });
});
