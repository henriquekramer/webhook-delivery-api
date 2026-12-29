import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createClient, type Client } from './app.ts';
import { db } from './db.ts';

const EVENT = { type: 'order.paid', data: { orderId: 42 } };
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
