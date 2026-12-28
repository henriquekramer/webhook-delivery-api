import { Prisma } from '../generated/client.ts';

/**
 * Quando o Prisma recusa os argumentos, a mensagem traz todos os valores enviados, como o
 * segredo de um destino. Mantém só a última linha, que diz o que estava errado.
 */
export function toLoggableError(error: unknown): unknown {
  if (!(error instanceof Prisma.PrismaClientValidationError)) return error;

  const loggable = new Error(error.message.trim().split('\n').at(-1));
  const frames = error.stack?.split('\n').filter((line) => line.startsWith('    at ')) ?? [];
  loggable.name = error.name;
  loggable.stack = [`${loggable.name}: ${loggable.message}`, ...frames].join('\n');

  return loggable;
}
