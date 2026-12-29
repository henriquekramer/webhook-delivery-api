import { pino, type Logger } from 'pino';
import { assertDbConnection, createDb } from './db.ts';
import { loadEnv, type Env } from './env.ts';
import type { PrismaClient } from './generated/client.ts';

/** O início comum à API e ao worker: configuração, log e banco. */
export async function startup(): Promise<{ env: Env; log: Logger; db: PrismaClient }> {
  const env = readEnv();

  // Texto legível em desenvolvimento; JSON, que as ferramentas de log leem, no resto.
  const log = pino(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {});

  const db = createDb(env.DATABASE_URL);
  await assertDbConnection(db);

  return { env, log, db };
}

function readEnv(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    // Só a mensagem: o stack trace não ajuda quem errou uma variável.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
