import { createDeliveryWorker, stopWorker } from './deliveries/worker.ts';
import { startup } from './startup.ts';

const { env, log, db } = await startup();

const worker = createDeliveryWorker({ db, redisUrl: env.REDIS_URL, log });
log.info('Worker aguardando entregas');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    const stopped = await stopWorker(worker);
    await db.$disconnect();

    if (!stopped) {
      log.warn('Redis não respondeu; encerrando sem esperar por ele');
      // A conexão com o Redis continua tentando e seguraria o processo.
      process.exit(1);
    }
  });
}
