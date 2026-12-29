import { sign } from './signature.ts';

const TIMEOUT_MS = 10_000;

export type SendRequest = { url: string; secret: string; id: string; body: string };

/** `status` é nulo quando o destino não respondeu; nesse caso, `error` diz o motivo. */
export type SendResult = {
  ok: boolean;
  status: number | null;
  error: string | null;
  durationMs: number;
};

/** Envia o aviso ao destino. Falha do destino ou da rede vira resultado, não exceção. */
export async function send(
  { url, secret, id, body }: SendRequest,
  timeoutMs = TIMEOUT_MS,
): Promise<SendResult> {
  const timestamp = Math.floor(Date.now() / 1000);
  // Um cronômetro: ao contrário do Date.now(), não muda se o relógio da máquina for ajustado.
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'webhook-delivery-api',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': sign(secret, id, timestamp, body),
      },
      body,
      // Um destino não pode desviar o aviso para outro endereço.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Só o status interessa. Descartar o corpo libera a conexão.
    await response.body?.cancel();

    return { ok: response.ok, status: response.status, error: null, durationMs: elapsed() };
  } catch (error) {
    return { ok: false, status: null, error: toErrorCode(error), durationMs: elapsed() };
  }
}

/** Só o código: a mensagem pode trazer a URL do destino, que não deve ir para o log. */
function toErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'NETWORK_ERROR';
  if (error.name === 'TimeoutError') return 'TIMEOUT';

  // O fetch lança sempre "fetch failed" e guarda o motivo no `cause`.
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : 'NETWORK_ERROR';
}
