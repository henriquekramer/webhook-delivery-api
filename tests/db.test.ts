import { expect, it } from 'vitest';
import { assertDbConnection, createDb } from '../src/db.ts';
import { db } from './db.ts';

it('grava e lê uma aplicação', async () => {
  const created = await db.application.create({ data: { name: 'Loja', apiKeyHash: 'a' } });

  expect(await db.application.findUnique({ where: { id: created.id } })).toEqual(created);
});

it('começa cada teste com as tabelas vazias', async () => {
  expect(await db.application.count()).toBe(0);
});

it('aceita banco no ar', async () => {
  await expect(assertDbConnection(db)).resolves.toBeUndefined();
});

it('acusa banco fora do ar', async () => {
  const offline = createDb('postgresql://postgres:postgres@127.0.0.1:1/webhooks');

  await expect(assertDbConnection(offline)).rejects.toThrow('Não foi possível conectar ao banco');
});
