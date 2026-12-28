import { expect, it } from 'vitest';
import { loadEnv } from '../src/env.ts';

const DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/webhooks';

it('usa os padrões quando só o obrigatório é informado', () => {
  expect(loadEnv({ DATABASE_URL })).toEqual({
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: 3000,
    DATABASE_URL,
  });
});

it('converte PORT para número', () => {
  expect(loadEnv({ DATABASE_URL, PORT: '8080' }).PORT).toBe(8080);
});

it.each(['abc', '', '0', '65536', '3000.5'])('recusa PORT=%j', (PORT) => {
  expect(() => loadEnv({ DATABASE_URL, PORT })).toThrow(/PORT/);
});

it('recusa HOST vazio', () => {
  expect(() => loadEnv({ DATABASE_URL, HOST: '' })).toThrow(/HOST/);
});

it('recusa NODE_ENV desconhecido', () => {
  expect(() => loadEnv({ DATABASE_URL, NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
});

it.each([undefined, '', 'localhost:5432/app', 'mongodb://localhost/app'])(
  'recusa DATABASE_URL=%j',
  (DATABASE_URL) => {
    expect(() => loadEnv({ DATABASE_URL })).toThrow(/DATABASE_URL/);
  },
);

it('mostra todos os campos inválidos de uma vez', () => {
  expect(() => loadEnv({ PORT: 'abc', NODE_ENV: 'prod' })).toThrow(
    /^Variáveis de ambiente inválidas:[\s\S]*NODE_ENV[\s\S]*PORT[\s\S]*DATABASE_URL/,
  );
});
