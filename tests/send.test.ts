import { Webhook } from 'standardwebhooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { send } from '../src/deliveries/send.ts';
import { generateSecret } from '../src/endpoints/secret.ts';
import { startDestination, type Destination } from './destination.ts';

const body = JSON.stringify({ type: 'order.paid', data: { cliente: 'João 🎉', total: 10.5 } });
const secret = generateSecret();

let destination: Destination;

beforeEach(async () => {
  destination = await startDestination();
});

afterEach(() => destination.close());

const sendTo = (path: string, timeoutMs?: number) =>
  send(
    { url: destination.url + path, secret, id: 'evento-1', body },
    { allowPrivate: true, ...(timeoutMs && { timeoutMs }) },
  );

describe('o que o destino recebe', () => {
  it('traz o corpo e os cabeçalhos do Standard Webhooks', async () => {
    await sendTo('/avisos?token=1');
    const [request] = destination.received;

    expect(request).toMatchObject({
      path: '/avisos?token=1',
      body,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'webhook-delivery-api',
        'webhook-id': 'evento-1',
        'webhook-timestamp': expect.stringMatching(/^\d{10}$/),
      },
    });
  });

  it('traz uma assinatura que a biblioteca oficial aceita', async () => {
    await sendTo('/');
    const [request] = destination.received;

    expect(new Webhook(secret).verify(request!.body, request!.headers)).toEqual(JSON.parse(body));
  });

  it.each<[string, { body?: string; secret?: string; id?: string }]>([
    ['o corpo mudou', { body: body.replace('10.5', '99.9') }],
    ['o segredo é outro', { secret: generateSecret() }],
    ['o id mudou', { id: 'evento-2' }],
  ])('a assinatura não vale se %s', async (_name, change) => {
    await sendTo('/');
    const [request] = destination.received;
    const changed = { id: 'evento-1', secret, body, ...change };
    const headers = { ...request!.headers, 'webhook-id': changed.id };

    expect(() => new Webhook(changed.secret).verify(changed.body, headers)).toThrow(
      'No matching signature found',
    );
  });
});

describe('o resultado do envio', () => {
  it.each([
    [200, true],
    [204, true],
    [302, false],
    [404, false],
    [500, false],
  ])('status %i: sucesso %s', async (status, ok) => {
    expect(await sendTo(`/${status}`)).toEqual({
      ok,
      status,
      error: null,
      durationMs: expect.any(Number),
    });
    // Uma requisição só: o 302 não foi seguido.
    expect(destination.received).toHaveLength(1);
  });

  it('desiste do destino que não responde a tempo', async () => {
    const { durationMs, ...result } = await sendTo('/silent', 200);

    expect(result).toEqual({ ok: false, status: null, error: 'TIMEOUT' });
    expect(durationMs).toBeGreaterThanOrEqual(190);
    expect(durationMs).toBeLessThan(2000);
    // A coluna do banco é um inteiro.
    expect(Number.isInteger(durationMs)).toBe(true);
  });

  it('devolve o código quando não consegue conectar', async () => {
    const closed = await startDestination();
    await closed.close();

    expect(
      await send({ url: closed.url, secret, id: 'evento-1', body }, { allowPrivate: true }),
    ).toEqual({
      ok: false,
      status: null,
      error: 'ECONNREFUSED',
      durationMs: expect.any(Number),
    });
  });

  it('não lança erro quando o domínio não existe', async () => {
    const result = await send({ url: 'http://nao-existe.invalid', secret, id: 'evento-1', body });

    expect(result).toEqual({
      ok: false,
      status: null,
      error: expect.stringMatching(/^E[A-Z_]+$/),
      durationMs: expect.any(Number),
    });
  });
});

describe('endereços internos', () => {
  it.each([
    ['o IP', 'http://127.0.0.1'],
    // O nome passa por uma consulta, como um domínio público que aponta para cá.
    ['um nome que aponta para ele', 'http://localhost'],
    ['o IP dentro de um IPv6', 'http://[::ffff:127.0.0.1]'],
    ['HTTPS', 'https://127.0.0.1'],
    ['um nome com HTTPS', 'https://localhost'],
  ])('não conecta: %s', async (_name, origin) => {
    const url = `${origin}:${new URL(destination.url).port}/`;

    const result = await send({ url, secret, id: 'evento-1', body });

    expect(result).toEqual({
      ok: false,
      status: null,
      error: 'BLOCKED_ADDRESS',
      durationMs: expect.any(Number),
    });
    expect(destination.connections()).toBe(0);
  });

  it('conecta quando é permitido', async () => {
    expect(await sendTo('/')).toMatchObject({ ok: true });
    expect(destination.connections()).toBe(1);
  });
});
