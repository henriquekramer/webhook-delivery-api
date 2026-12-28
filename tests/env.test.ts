import { expect, it } from 'vitest';
import { loadEnv } from '../src/env.ts';

it('usa os padrões quando nada é informado', () => {
  expect(loadEnv({})).toEqual({ NODE_ENV: 'development', HOST: '127.0.0.1', PORT: 3000 });
});

it('converte PORT para número', () => {
  expect(loadEnv({ PORT: '8080' }).PORT).toBe(8080);
});

it.each(['abc', '', '0', '65536', '3000.5'])('recusa PORT=%j', (PORT) => {
  expect(() => loadEnv({ PORT })).toThrow(/PORT/);
});

it('recusa HOST vazio', () => {
  expect(() => loadEnv({ HOST: '' })).toThrow(/HOST/);
});

it('recusa NODE_ENV desconhecido', () => {
  expect(() => loadEnv({ NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
});

it('mostra todos os campos inválidos de uma vez', () => {
  expect(() => loadEnv({ PORT: 'abc', NODE_ENV: 'prod' })).toThrow(
    /^Variáveis de ambiente inválidas:[\s\S]*NODE_ENV[\s\S]*PORT/,
  );
});
