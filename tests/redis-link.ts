import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export type RedisLink = Awaited<ReturnType<typeof startRedisLink>>;

/**
 * Um caminho próprio até o Redis dos testes. `cut` o derruba na hora: quem está conectado
 * perde a conexão e não consegue outra, como se o Redis tivesse parado. `freeze` mantém as
 * conexões abertas, mas nada mais é respondido.
 */
export async function startRedisLink(redisUrl: string) {
  const { hostname, port } = new URL(redisUrl);
  const sockets = new Set<Socket>();

  const server = createServer((client) => {
    const redis = connect(Number(port), hostname);
    for (const socket of [client, redis]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    client.pipe(redis).pipe(client);
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `redis://127.0.0.1:${(server.address() as AddressInfo).port}`,
    freeze: () => {
      for (const socket of sockets) socket.unpipe().pause();
    },
    cut: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
