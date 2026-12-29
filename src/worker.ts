import { createDeliveryWorker } from './deliveries/worker.ts';
import { startup } from './startup.ts';

const { env, log, db } = await startup();

const worker = createDeliveryWorker({ db, redisUrl: env.REDIS_URL, log });
log.info('Worker aguardando entregas');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    // Para de pegar entregas novas e espera as que estão em andamento.
    await worker.close();
    await db.$disconnect();
  });
}
