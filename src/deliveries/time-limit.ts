import { setTimeout } from 'node:timers/promises';

/** Espera a promessa só até o limite. Diz se ela terminou a tempo. */
export async function finishesWithin(limitMs: number, promise: Promise<unknown>): Promise<boolean> {
  const timer = new AbortController();

  try {
    return await Promise.race([
      promise.then(() => true),
      setTimeout(limitMs, false, { signal: timer.signal }),
    ]);
  } finally {
    // Sem isto, o cronômetro seguraria o processo aberto até o fim do limite.
    timer.abort();
  }
}
