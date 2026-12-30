import { lookup } from 'node:dns';
import http, { type IncomingMessage, type RequestOptions } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { hostOf, isPrivateAddress } from '../endpoints/private-address.ts';
import { sign } from './signature.ts';

const TIMEOUT_MS = 10_000;

export type SendRequest = { url: string; secret: string; id: string; body: string };

export type SendOptions = {
  timeoutMs?: number;
  /** Permite endereços internos. Só em desenvolvimento e nos testes. */
  allowPrivate?: boolean;
};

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
  { timeoutMs = TIMEOUT_MS, allowPrivate = false }: SendOptions = {},
): Promise<SendResult> {
  const timestamp = Math.floor(Date.now() / 1000);
  // Um cronômetro: ao contrário do Date.now(), não muda se o relógio da máquina for ajustado.
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);

  try {
    // Com um IP na URL não há consulta ao DNS, então a conferência é aqui.
    if (!allowPrivate && isIP(hostOf(url))) assertPublic(hostOf(url));

    const response = await post(url, body, {
      headers: {
        'content-type': 'application/json',
        'user-agent': 'webhook-delivery-api',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': sign(secret, id, timestamp, body),
      },
      // Vale para o envio inteiro, da consulta ao DNS até a resposta.
      signal: AbortSignal.timeout(timeoutMs),
      ...(!allowPrivate && { lookup: lookupPublic }),
    });
    // Só o status interessa. Fechar a conexão evita ler um corpo que pode não ter fim.
    response.destroy();

    const status = response.statusCode ?? 0;
    return { ok: status >= 200 && status < 300, status, error: null, durationMs: elapsed() };
  } catch (error) {
    return { ok: false, status: null, error: toErrorCode(error), durationMs: elapsed() };
  }
}

/**
 * Usa o `request` do Node porque o `fetch` não deixa conferir o IP. Ele também não segue
 * redirecionamentos, então um destino não desvia o aviso para outro endereço.
 */
function post(url: string, body: string, options: RequestOptions): Promise<IncomingMessage> {
  const { request } = url.toLowerCase().startsWith('https:') ? https : http;

  return new Promise((resolve, reject) => {
    // agent: false abre uma conexão nova a cada envio, sempre com o IP conferido.
    request(url, { ...options, method: 'POST', agent: false }, resolve)
      .on('error', reject)
      .end(body);
  });
}

/**
 * A consulta ao DNS de sempre, que recusa endereços internos. A conexão usa o mesmo IP conferido
 * aqui. Olhar só a URL não basta: um domínio público pode apontar para a rede interna.
 */
const lookupPublic: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, []);

    try {
      for (const { address } of addresses) assertPublic(address);
    } catch (blocked) {
      return callback(blocked as NodeJS.ErrnoException, []);
    }

    if (options.all) return callback(null, addresses);
    const [first] = addresses;
    callback(null, first!.address, first!.family);
  });
};

function assertPublic(ip: string): void {
  if (isPrivateAddress(ip)) {
    throw Object.assign(new Error('Endereço interno'), { code: 'BLOCKED_ADDRESS' });
  }
}

/** Só o código: a mensagem pode trazer a URL do destino, que não deve ir para o log. */
function toErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code !== 'string') return 'NETWORK_ERROR';

  return code === 'ABORT_ERR' ? 'TIMEOUT' : code;
}
