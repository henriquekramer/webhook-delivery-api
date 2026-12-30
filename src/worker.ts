import { createDeliveryQueue } from './deliveries/queue.ts';
import { startSweeping } from './deliveries/sweep.ts';
import { createDeliveryWorker, stopWorker } from './deliveries/worker.ts';
import { startup } from './startup.ts';

const { env, log, db } = await startup();

const worker = createDeliveryWorker({
  db,
  redisUrl: env.REDIS_URL,
  log,
  secretsKey: env.SECRETS_KEY,
  allowPrivate: env.ALLOW_PRIVATE_ENDPOINTS,
});
log.info('Worker aguardando entregas');

const queue = createDeliveryQueue(env.REDIS_URL, log);
const stopSweeping = startSweeping(db, queue, log);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopSweeping();
    const stopped = await stopWorker(worker);
    await queue.close();
    await db.$disconnect();

    if (!stopped) {
      log.warn('Redis não respondeu; encerrando sem esperar por ele');
      // A conexão com o Redis continua tentando e seguraria o processo.
      process.exit(1);
    }
  });
}
