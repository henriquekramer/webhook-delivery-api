import { buildApp } from './app.ts';
import { assertDbConnection, createDb } from './db.ts';
import { loadEnv, type Env } from './env.ts';

function readEnv(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    // Só a mensagem: o stack trace não ajuda quem errou uma variável.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const env = readEnv();

const db = createDb(env.DATABASE_URL);
await assertDbConnection(db);

const app = buildApp({
  db,
  // Texto legível em desenvolvimento; JSON, que as ferramentas de log leem, no resto.
  logger: env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : true,
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Para de aceitar conexões e espera as requisições em andamento.
  process.once(signal, () => app.close());
}

// Roda depois da última requisição, que ainda pode precisar do banco.
app.addHook('onClose', () => db.$disconnect());

// Sem catch: se a porta estiver ocupada, o Node mostra o erro e termina com código 1.
await app.listen({ host: env.HOST, port: env.PORT });
