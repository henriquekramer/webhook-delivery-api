import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { setTimeout } from 'node:timers/promises';

export type Destination = Awaited<ReturnType<typeof startDestination>>;
type Received = { path: string; headers: Record<string, string>; body: string };

/**
 * Destino de verdade, em uma porta livre. Responde com o status da URL: `/500` devolve 500.
 * O `/recovers` falha na primeira requisição e aceita as seguintes.
 */
export async function startDestination() {
  const received: Received[] = [];

  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    received.push({ path, headers: toRecord(request.headers), body: await text(request) });

    // Recebe, mas nunca responde.
    if (path === '/silent') return;
    if (path === '/slow') await setTimeout(300);

    const failing = path === '/recovers' && received.length === 1;
    const status = failing ? 503 : Number(path.slice(1)) || 200;

    response.writeHead(status, { location: '/redirected' }).end();
  });

  let connections = 0;
  server.on('connection', () => connections++);

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    /** Quantas vezes alguém conectou, mesmo sem mandar uma requisição. */
    connections: () => connections,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}

const toRecord = (headers: IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, String(value)]));
