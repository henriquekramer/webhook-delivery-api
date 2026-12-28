import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.ts';

export function createDb(url: string): PrismaClient {
  // Sem o limite, uma conexão que não responde ficaria esperando para sempre.
  const adapter = new PrismaPg({ connectionString: url, connectionTimeoutMillis: 5000 });

  return new PrismaClient({ adapter });
}

/** O `$connect()` do Prisma 7 não acusa banco fora do ar; só uma consulta acusa. */
export async function assertDbConnection(db: PrismaClient): Promise<void> {
  try {
    await db.$queryRaw`SELECT 1`;
  } catch (cause) {
    throw new Error('Não foi possível conectar ao banco. Ele está rodando?', { cause });
  }
}
