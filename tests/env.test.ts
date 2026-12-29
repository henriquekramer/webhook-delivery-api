import { expect, it } from 'vitest';
import { loadEnv } from '../src/env.ts';

const DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/webhooks';
const REDIS_URL = 'redis://127.0.0.1:6379';
const REQUIRED = { DATABASE_URL, REDIS_URL };

it('usa os padrões quando só o obrigatório é informado', () => {
  expect(loadEnv(REQUIRED)).toEqual({
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: 3000,
    ...REQUIRED,
    ALLOW_PRIVATE_ENDPOINTS: false,
  });
});

it('converte PORT para número', () => {
  expect(loadEnv({ ...REQUIRED, PORT: '8080' }).PORT).toBe(8080);
});

it.each(['abc', '', '0', '65536', '3000.5'])('recusa PORT=%j', (PORT) => {
  expect(() => loadEnv({ ...REQUIRED, PORT })).toThrow(/PORT/);
});

it('recusa HOST vazio', () => {
  expect(() => loadEnv({ ...REQUIRED, HOST: '' })).toThrow(/HOST/);
});

it('recusa NODE_ENV desconhecido', () => {
  expect(() => loadEnv({ ...REQUIRED, NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
});

it.each([undefined, '', 'localhost:5432/app', 'mongodb://localhost/app'])(
  'recusa DATABASE_URL=%j',
  (DATABASE_URL) => {
    expect(() => loadEnv({ ...REQUIRED, DATABASE_URL })).toThrow(/DATABASE_URL/);
  },
);

it.each([undefined, '', 'localhost:6379', 'http://localhost:6379'])(
  'recusa REDIS_URL=%j',
  (REDIS_URL) => {
    expect(() => loadEnv({ ...REQUIRED, REDIS_URL })).toThrow(/REDIS_URL/);
  },
);

it.each([
  ['true', true],
  ['false', false],
])('lê ALLOW_PRIVATE_ENDPOINTS=%s', (value, expected) => {
  const env = loadEnv({ ...REQUIRED, ALLOW_PRIVATE_ENDPOINTS: value });

  expect(env.ALLOW_PRIVATE_ENDPOINTS).toBe(expected);
});

it.each(['', 'sim', '2'])('recusa ALLOW_PRIVATE_ENDPOINTS=%j', (value) => {
  expect(() => loadEnv({ ...REQUIRED, ALLOW_PRIVATE_ENDPOINTS: value })).toThrow(
    /ALLOW_PRIVATE_ENDPOINTS/,
  );
});

it('mostra todos os campos inválidos de uma vez', () => {
  expect(() => loadEnv({ PORT: 'abc', NODE_ENV: 'prod' })).toThrow(
    /^Variáveis de ambiente inválidas:[\s\S]*NODE_ENV[\s\S]*PORT[\s\S]*DATABASE_URL[\s\S]*REDIS_URL/,
  );
});
