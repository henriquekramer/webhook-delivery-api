import { assertDbConnection, createDb } from '../src/db.ts';
import { encryptSecret, isReadable } from '../src/endpoints/secret.ts';
import { loadEnv } from '../src/env.ts';

// Cifra os segredos gravados antes de existir a cifra. Rodar de novo não muda nada.
const env = loadEnv(process.env);
const db = createDb(env.DATABASE_URL);

try {
  await assertDbConnection(db);
  const endpoints = await db.endpoint.findMany({ select: { id: true, secret: true } });
  const readable = endpoints.filter(({ secret }) => isReadable(secret));

  for (const { id, secret } of readable) {
    await db.endpoint.update({
      where: { id },
      data: { secret: encryptSecret(secret, env.SECRETS_KEY) },
    });
  }

  console.log(`Segredos cifrados: ${readable.length}`);
} finally {
  await db.$disconnect();
}
