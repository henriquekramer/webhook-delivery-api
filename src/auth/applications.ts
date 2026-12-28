import type { PrismaClient } from '../generated/client.ts';
import { generateApiKey, hashApiKey } from './api-key.ts';

/** A chave só existe neste retorno: o banco guarda apenas o hash. */
export async function createApplication(
  db: PrismaClient,
  name: string,
): Promise<{ id: string; name: string; apiKey: string }> {
  const apiKey = generateApiKey();
  const { id } = await db.application.create({ data: { name, apiKeyHash: hashApiKey(apiKey) } });

  return { id, name, apiKey };
}
