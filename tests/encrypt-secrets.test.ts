import { spawnSync } from 'node:child_process';
import { expect, inject, it } from 'vitest';
import { createApplication } from '../src/auth/applications.ts';
import { decryptSecret, encryptSecret, generateSecret } from '../src/endpoints/secret.ts';
import { db } from './db.ts';
import { secretsKey } from './secrets-key.ts';

const run = () =>
  spawnSync(process.execPath, ['scripts/encrypt-secrets.ts'], {
    env: {
      ...process.env,
      DATABASE_URL: inject('databaseUrl'),
      REDIS_URL: inject('redisUrl'),
      SECRETS_KEY: secretsKey.toString('base64'),
    },
    encoding: 'utf8',
  });

async function createEndpoint(secret: string): Promise<string> {
  const { id: applicationId } = await createApplication(db, 'Loja');
  const data = { applicationId, url: 'https://destino.com', eventTypes: ['a'], secret };
  return (await db.endpoint.create({ data })).id;
}

const storedSecret = async (id: string) =>
  (await db.endpoint.findUniqueOrThrow({ where: { id } })).secret;

it('cifra os segredos que ainda estão legíveis, uma vez só', async () => {
  const secret = generateSecret();
  const readable = await createEndpoint(secret);
  const alreadyEncrypted = encryptSecret(generateSecret(), secretsKey);
  const encrypted = await createEndpoint(alreadyEncrypted);

  const first = run();

  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toContain('Segredos cifrados: 1');
  expect(first.stdout).not.toContain(secret);
  const stored = await storedSecret(readable);
  expect(decryptSecret(stored, secretsKey)).toBe(secret);
  expect(await storedSecret(encrypted)).toBe(alreadyEncrypted);

  expect(run().stdout).toContain('Segredos cifrados: 0');
  expect(await storedSecret(readable)).toBe(stored);
});
