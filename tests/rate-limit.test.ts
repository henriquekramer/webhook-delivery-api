import { pino } from 'pino';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createRedis } from '../src/redis.ts';
import { buildTestApp, createClient } from './app.ts';
import { startRedisLink, type RedisLink } from './redis-link.ts';

const log = pino({ level: 'silent' });

let link: RedisLink;
let redis: ReturnType<typeof createRedis>;

beforeEach(async () => {
  link = await startRedisLink(inject('redisUrl'));
  redis = createRedis(link.url, log);
  await vi.waitFor(() => expect(redis.status).toBe('ready'), 5000);
});

afterEach(() => {
  redis.disconnect();
  link.cut();
});

it('recusa a requisição seguinte ao limite e diz quando tentar de novo', async () => {
  const loja = await createClient(buildTestApp({ redis, maxPerMinute: 2 }), 'Loja');

  expect((await loja.get('/endpoints')).statusCode).toBe(200);
  expect((await loja.get('/deliveries')).statusCode).toBe(200);
  const res = await loja.get('/endpoints');

  expect(res.statusCode).toBe(429);
  expect(res.json()).toEqual({
    error: { code: 'RATE_LIMITED', message: 'Limite de requisições atingido. Aguarde e repita.' },
  });
  const retryAfter = Number(res.headers['retry-after']);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(60);
});

it('conta cada aplicação separadamente', async () => {
  const app = buildTestApp({ redis, maxPerMinute: 1 });
  const loja = await createClient(app, 'Loja');
  const outra = await createClient(app, 'Outra');

  await loja.get('/endpoints');

  expect((await loja.get('/endpoints')).statusCode).toBe(429);
  expect((await outra.get('/endpoints')).statusCode).toBe(200);
});

it('soma as requisições de todas as cópias da API', async () => {
  const loja = await createClient(buildTestApp({ redis, maxPerMinute: 1 }), 'Loja');
  const otherCopy = buildTestApp({ redis, maxPerMinute: 1 });

  await loja.get('/endpoints');
  const res = await otherCopy.inject({ url: '/endpoints', headers: loja.headers });

  expect(res.statusCode).toBe(429);
});

it('não conta as rotas abertas nem muda a resposta de quem não tem chave', async () => {
  const app = buildTestApp({ redis, maxPerMinute: 1 });

  for (let i = 0; i < 3; i++) {
    expect((await app.inject('/health')).statusCode).toBe(200);
    expect((await app.inject('/docs/json')).statusCode).toBe(200);
    expect((await app.inject('/endpoints')).statusCode).toBe(401);
  }
});

it('permite 600 requisições por minuto', async () => {
  const loja = await createClient(buildTestApp({ redis }), 'Loja');

  expect((await loja.get('/endpoints')).headers).toMatchObject({
    'x-ratelimit-limit': '600',
    'x-ratelimit-remaining': '599',
  });
});

it.each([
  ['fora do ar', () => link.cut()],
  ['travado, sem responder', () => link.freeze()],
])('com o Redis %s, atende sem limite e sem demora', async (_name, breakRedis) => {
  const loja = await createClient(buildTestApp({ redis, maxPerMinute: 1 }), 'Loja');
  await loja.get('/endpoints');
  breakRedis();

  for (let i = 0; i < 2; i++) {
    const start = performance.now();
    expect((await loja.get('/endpoints')).statusCode).toBe(200);
    expect(performance.now() - start).toBeLessThan(1000);
  }
});
