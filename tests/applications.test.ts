import { expect, it } from 'vitest';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.ts';
import { createApplication } from '../src/auth/applications.ts';
import { db } from './db.ts';

it('guarda só o hash da chave', async () => {
  const { id, apiKey } = await createApplication(db, 'Loja');
  const saved = await db.application.findUniqueOrThrow({ where: { id } });

  expect(apiKey).toMatch(/^whk_[\w-]{43}$/);
  expect(saved.name).toBe('Loja');
  expect(saved.apiKeyHash).toBe(hashApiKey(apiKey));
  expect(JSON.stringify(saved)).not.toContain(apiKey);
});

it('gera uma chave diferente a cada vez', () => {
  expect(generateApiKey()).not.toBe(generateApiKey());
});

it('calcula sempre o mesmo hash para a mesma chave', () => {
  // SHA-256 de "abc", valor público do padrão.
  expect(hashApiKey('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});
