import { buildApp } from './app.ts';
import { createDeliveryQueue } from './deliveries/queue.ts';
import { createRedis } from './redis.ts';
import { startup } from './startup.ts';

const { env, log, db } = await startup();

const queue = createDeliveryQueue(env.REDIS_URL, log);
const redis = createRedis(env.REDIS_URL, log);
const app = buildApp({
  db,
  queue,
  redis,
  log,
  secretsKey: env.SECRETS_KEY,
  allowPrivate: env.ALLOW_PRIVATE_ENDPOINTS,
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Para de aceitar conexões e espera as requisições em andamento.
  process.once(signal, () => app.close());
}

// Roda depois da última requisição, que ainda pode precisar da fila e do banco.
app.addHook('onClose', async () => {
  await queue.close();
  redis.disconnect();
  await db.$disconnect();
});

// Sem catch: se a porta estiver ocupada, o Node mostra o erro e termina com código 1.
await app.listen({ host: env.HOST, port: env.PORT });
