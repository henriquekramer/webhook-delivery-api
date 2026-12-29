import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryQueue } from '../src/deliveries/queue.ts';
import { buildTestApp, createClient, type Client } from './app.ts';
import { db } from './db.ts';

const EVENT = { type: 'order.paid', data: { orderId: 42 } };
const UNKNOWN_ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';

const enqueue = vi.fn<DeliveryQueue['enqueue']>(async () => {});

let app: FastifyInstance;
let loja: Client;
let outra: Client;

beforeEach(async () => {
  enqueue.mockClear();
  app = buildTestApp({ queue: { add: async () => {}, enqueue, close: async () => {} } });
  loja = await createClient(app, 'Loja');
  outra = await createClient(app, 'Outra');
});

afterEach(() => app.close());

async function createEndpoint(client: Client, eventTypes: string[]): Promise<string> {
  const res = await client.post('/endpoints', { url: 'https://destino.com', eventTypes });
  return res.json().id;
}

describe('POST /events', () => {
  it('cria uma entrega por destino ativo que escuta o tipo', async () => {
    const estoque = await createEndpoint(loja, ['order.paid', 'order.canceled']);
    const nota = await createEndpoint(loja, ['order.paid']);
    const inativo = await createEndpoint(loja, ['order.paid']);
    await loja.patch(`/endpoints/${inativo}`, { active: false });
    await createEndpoint(loja, ['order.canceled']);
    await createEndpoint(outra, ['order.paid']);

    const res = await loja.post('/events', EVENT);

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({
      id: expect.any(String),
      type: 'order.paid',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      deliveries: expect.any(Array),
    });
    expect(res.json().deliveries).toHaveLength(2);
    expect(res.json().deliveries).toEqual(
      expect.arrayContaining(
        [estoque, nota].map((endpointId) => ({
          id: expect.any(String),
          endpointId,
          status: 'pending',
          finishedAt: null,
          nextAttemptAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
        })),
      ),
    );
    expect(await db.delivery.count()).toBe(2);
  });

  it('aceita o evento mesmo sem destino', async () => {
    const res = await loja.post('/events', EVENT);

    expect(res.statusCode).toBe(202);
    expect(res.json().deliveries).toEqual([]);
    expect(await db.event.count()).toBe(1);
  });

  it.each([
    ['tipo fora do formato', { type: 'Order Paid' }, 'type'],
    ['data que é uma lista', { data: [1] }, 'data'],
    ['data que é um texto', { data: 'x' }, 'data'],
    ['falta de data', { data: undefined }, 'data'],
  ])('recusa %s', async (_name, change, path) => {
    const res = await loja.post('/events', { ...EVENT, ...change });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual([{ path, message: expect.any(String) }]);
    expect(await db.event.count()).toBe(0);
  });

  it('recusa corpo acima de 256 KB', async () => {
    const withText = (length: number) => ({ ...EVENT, data: { text: 'x'.repeat(length) } });

    expect((await loja.post('/events', withText(255 * 1024))).statusCode).toBe(202);

    const res = await loja.post('/events', withText(256 * 1024));
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('exige a API key', async () => {
    const res = await app.inject({ method: 'POST', url: '/events', payload: EVENT });

    expect(res.statusCode).toBe(401);
  });
});

describe('POST /events com Idempotency-Key', () => {
  const KEY = { 'idempotency-key': 'pedido-42-pago' };

  it('devolve o evento original quando o pedido se repete', async () => {
    await createEndpoint(loja, ['order.paid']);
    const first = await loja.post('/events', EVENT, KEY);

    const second = await loja.post('/events', EVENT, KEY);

    expect(second.statusCode).toBe(202);
    expect(second.json()).toEqual(first.json());
    expect(await db.event.count()).toBe(1);
    expect(await db.delivery.count()).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('na repetição, mostra a situação atual das entregas, sem criar para destinos novos', async () => {
    await createEndpoint(loja, ['order.paid']);
    await loja.post('/events', EVENT, KEY);
    await db.delivery.updateMany({ data: { status: 'delivered', nextAttemptAt: null } });
    await createEndpoint(loja, ['order.paid']);

    const { deliveries } = (await loja.post('/events', EVENT, KEY)).json();

    expect(deliveries).toMatchObject([{ status: 'delivered' }]);
  });

  it.each([
    ['campos em outra ordem', { a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }],
    // O JSON não guarda o sinal do zero: o banco devolve 0.
    ['zero negativo', '{"n":-0}', '{"n":-0}'],
  ])('trata como igual: %s', async (_name, original, repeated) => {
    const send = (data: object | string) =>
      app.inject({
        method: 'POST',
        url: '/events',
        headers: { ...loja.headers, ...KEY, 'content-type': 'application/json' },
        payload: `{"type":"order.paid","data":${typeof data === 'string' ? data : JSON.stringify(data)}}`,
      });
    const first = await send(original);

    const second = await send(repeated);

    expect(second.statusCode).toBe(202);
    expect(second.json().id).toBe(first.json().id);
  });

  it.each([
    ['outro conteúdo', { data: { orderId: 43 } }],
    ['um campo a mais', { data: { orderId: 42, total: 10 } }],
    ['outro tipo', { type: 'order.canceled' }],
  ])('recusa a mesma chave com %s', async (_name, change) => {
    await loja.post('/events', EVENT, KEY);

    const res = await loja.post('/events', { ...EVENT, ...change }, KEY);

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await db.event.count()).toBe(1);
  });

  it('em pedidos simultâneos, cria um evento só', async () => {
    await createEndpoint(loja, ['order.paid']);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => loja.post('/events', EVENT, KEY)),
    );

    expect(responses.map(({ statusCode }) => statusCode)).toEqual(Array(5).fill(202));
    expect(new Set(responses.map((res) => res.json().id)).size).toBe(1);
    expect(await db.delivery.count()).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('a mesma chave em outra aplicação é outro evento', async () => {
    const { id } = (await loja.post('/events', EVENT, KEY)).json();

    const res = await outra.post('/events', { ...EVENT, data: {} }, KEY);

    expect(res.statusCode).toBe(202);
    expect(res.json().id).not.toBe(id);
  });

  it('sem a chave, cada pedido cria um evento', async () => {
    await loja.post('/events', EVENT);
    await loja.post('/events', EVENT);

    expect(await db.event.count()).toBe(2);
  });

  it('aceita até 255 caracteres', async () => {
    const res = await loja.post('/events', EVENT, { 'idempotency-key': 'x'.repeat(255) });

    expect(res.statusCode).toBe(202);
  });

  it.each([
    ['vazia', ''],
    ['longa demais', 'x'.repeat(256)],
  ])('recusa chave %s', async (_name, key) => {
    const res = await loja.post('/events', EVENT, { 'idempotency-key': key });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual([
      { path: 'idempotency-key', message: expect.any(String) },
    ]);
    expect(await db.event.count()).toBe(0);
  });
});

describe('GET /events/:id', () => {
  it('devolve o evento com o conteúdo intacto e as entregas', async () => {
    await createEndpoint(loja, ['order.paid']);
    const data = {
      cliente: 'João',
      nulo: '\u0000',
      itens: [{ preço: 10.5, brinde: null }, []],
      $type: 'texto',
    };
    const created = (await loja.post('/events', { ...EVENT, data })).json();

    const res = await loja.get(`/events/${created.id}`);

    expect(res.statusCode).toBe(200);
    expect(created.deliveries).toHaveLength(1);
    expect(res.json()).toEqual({ ...created, data });
  });

  it('responde igual para evento de outra aplicação e para o que não existe', async () => {
    const { id } = (await loja.post('/events', EVENT)).json();
    const alheio = await outra.get(`/events/${id}`);
    const inexistente = await outra.get(`/events/${UNKNOWN_ID}`);

    expect(alheio.statusCode).toBe(404);
    expect(alheio.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Evento não encontrado.' },
    });
    expect(inexistente.json()).toEqual(alheio.json());
  });
});
