import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret } from '../src/endpoints/secret.ts';
import { buildTestApp, createClient, type Client } from './app.ts';
import { db } from './db.ts';
import { secretsKey } from './secrets-key.ts';

const VALID = { url: 'https://transportadora.com/avisos', eventTypes: ['order.paid'] };
const UNKNOWN_ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';

let app: FastifyInstance;
let loja: Client;
let outra: Client;

beforeEach(async () => {
  app = buildTestApp();
  loja = await createClient(app, 'Loja');
  outra = await createClient(app, 'Outra');
});

afterEach(() => app.close());

describe('POST /endpoints', () => {
  it('cadastra o destino ativo e devolve o segredo', async () => {
    const res = await loja.post('/endpoints', VALID);

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      id: expect.any(String),
      ...VALID,
      active: true,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      secret: expect.stringMatching(/^whsec_[A-Za-z0-9+/]{43}=$/),
    });
  });

  it('liga o destino à aplicação da chave, mesmo que o corpo diga outra', async () => {
    const res = await loja.post('/endpoints', { ...VALID, applicationId: outra.id });
    const saved = await db.endpoint.findUniqueOrThrow({ where: { id: res.json().id } });

    expect(saved.applicationId).toBe(loja.id);
  });

  it('guarda o segredo cifrado', async () => {
    const { id, secret } = (await loja.post('/endpoints', VALID)).json();
    const saved = await db.endpoint.findUniqueOrThrow({ where: { id } });

    expect(saved.secret).not.toContain(secret);
    expect(decryptSecret(saved.secret, secretsKey)).toBe(secret);
  });

  it('gera um segredo diferente para cada destino', async () => {
    const first = await loja.post('/endpoints', VALID);
    const second = await loja.post('/endpoints', VALID);

    expect(first.json().secret).not.toBe(second.json().secret);
  });

  it.each([
    ['outro protocolo', { url: 'ftp://a.co' }, 'url'],
    ['URL sem protocolo', { url: 'a.co' }, 'url'],
    ['URL com usuário e senha', { url: 'https://u:p@a.co' }, 'url'],
    ['URL longa demais', { url: `https://a.co/${'x'.repeat(2048)}` }, 'url'],
    ['nenhum tipo', { eventTypes: [] }, 'eventTypes'],
    ['tipo repetido', { eventTypes: ['a', 'a'] }, 'eventTypes'],
    ['tipo com maiúscula', { eventTypes: ['Order.Paid'] }, 'eventTypes.0'],
    ['tipo com ponto duplo', { eventTypes: ['order..paid'] }, 'eventTypes.0'],
  ])('recusa %s', async (_name, change, path) => {
    const res = await loja.post('/endpoints', { ...VALID, ...change });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual([{ path, message: expect.any(String) }]);
    expect(await db.endpoint.count()).toBe(0);
  });

  it('exige a API key', async () => {
    const res = await app.inject({ method: 'POST', url: '/endpoints', payload: VALID });

    expect(res.statusCode).toBe(401);
  });
});

describe('GET /endpoints', () => {
  it('lista só os da própria aplicação, do mais novo para o mais antigo', async () => {
    const create = (applicationId: string, url: string, createdAt: string) =>
      db.endpoint.create({
        data: { applicationId, url, eventTypes: ['a'], secret: 'whsec_x', createdAt },
      });
    await create(loja.id, 'https://antigo.com', '2026-01-01T00:00:00Z');
    await create(loja.id, 'https://novo.com', '2026-02-01T00:00:00Z');
    await create(outra.id, 'https://outra.com', '2026-03-01T00:00:00Z');

    const res = await loja.get('/endpoints');

    expect(res.statusCode).toBe(200);
    expect(res.json().map((endpoint: { url: string }) => endpoint.url)).toEqual([
      'https://novo.com',
      'https://antigo.com',
    ]);
  });

  it('não traz o segredo', async () => {
    const { secret } = (await loja.post('/endpoints', VALID)).json();
    const res = await loja.get('/endpoints');

    expect(res.json()).toHaveLength(1);
    expect(res.body).not.toContain(secret);
    expect(res.json()[0]).not.toHaveProperty('secret');
  });
});

describe('GET /endpoints/:id', () => {
  it('devolve o destino, sem o segredo', async () => {
    const { secret, ...endpoint } = (await loja.post('/endpoints', VALID)).json();
    const res = await loja.get(`/endpoints/${endpoint.id}`);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(endpoint);
    expect(res.body).not.toContain(secret);
  });

  it('responde igual para destino de outra aplicação e para o que não existe', async () => {
    const { id } = (await loja.post('/endpoints', VALID)).json();
    const alheio = await outra.get(`/endpoints/${id}`);
    const inexistente = await outra.get(`/endpoints/${UNKNOWN_ID}`);

    expect(alheio.statusCode).toBe(404);
    expect(alheio.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Destino não encontrado.' },
    });
    expect(inexistente.json()).toEqual(alheio.json());
  });

  it('recusa id que não é UUID', async () => {
    expect((await loja.get('/endpoints/123')).statusCode).toBe(400);
  });
});

describe('PATCH /endpoints/:id', () => {
  let secret: string;
  let endpoint: { id: string };
  let url: string;

  beforeEach(async () => {
    ({ secret, ...endpoint } = (await loja.post('/endpoints', VALID)).json());
    url = `/endpoints/${endpoint.id}`;
  });

  it.each([
    { url: 'https://nova.com' },
    { eventTypes: ['order.canceled', 'order.paid'] },
    { active: false },
  ])('altera só o campo enviado: %j', async (change) => {
    const res = await loja.patch(url, change);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ...endpoint, ...change });
    expect((await loja.get(url)).json()).toEqual({ ...endpoint, ...change });
  });

  it('reativa um destino', async () => {
    await loja.patch(url, { active: false });

    expect((await loja.patch(url, { active: true })).json().active).toBe(true);
  });

  it('não troca nem mostra o segredo', async () => {
    const res = await loja.patch(url, { active: false, secret: 'whsec_outro' });
    const saved = await db.endpoint.findUniqueOrThrow({ where: { id: endpoint.id } });

    expect(res.json()).not.toHaveProperty('secret');
    expect(decryptSecret(saved.secret, secretsKey)).toBe(secret);
  });

  it.each([
    ['corpo vazio', {}],
    ['só campo desconhecido', { nome: 'x' }],
    ['valor inválido', { url: 'ftp://a.co' }],
  ])('recusa %s', async (_name, change) => {
    const res = await loja.patch(url, change);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('não altera destino de outra aplicação', async () => {
    const res = await outra.patch(url, { active: false });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toBe('Destino não encontrado.');
    expect((await loja.get(url)).json()).toEqual(endpoint);
  });

  it('responde 404 para id que não existe', async () => {
    expect((await loja.patch(`/endpoints/${UNKNOWN_ID}`, { active: false })).statusCode).toBe(404);
  });
});

describe('endereços internos', () => {
  const PRIVATE = [
    'http://127.0.0.1:4000',
    'http://localhost',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]',
  ];

  beforeEach(async () => {
    await app.close();
    app = buildTestApp({ allowPrivate: false });
    loja = await createClient(app, 'Loja protegida');
  });

  it.each(PRIVATE)('recusa o cadastro de %s', async (url) => {
    const res = await loja.post('/endpoints', { ...VALID, url });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'url', message: expect.any(String) }],
    });
    expect(await db.endpoint.count()).toBe(0);
  });

  it.each(PRIVATE)('recusa trocar a URL para %s', async (url) => {
    const { id } = (await loja.post('/endpoints', VALID)).json();

    const res = await loja.patch(`/endpoints/${id}`, { url });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual([{ path: 'url', message: expect.any(String) }]);
    expect((await loja.get(`/endpoints/${id}`)).json().url).toBe(VALID.url);
  });

  it('continua aceitando endereço público e edição sem URL', async () => {
    const created = await loja.post('/endpoints', VALID);
    const edited = await loja.patch(`/endpoints/${created.json().id}`, { active: false });

    expect([created.statusCode, edited.statusCode]).toEqual([201, 200]);
  });
});
