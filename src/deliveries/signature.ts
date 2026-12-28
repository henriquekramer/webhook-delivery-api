import { createHmac } from 'node:crypto';

/**
 * Assinatura do Standard Webhooks. Cobre também o id e o horário (em segundos), para que
 * ninguém reaproveite um aviso antigo trocando só os cabeçalhos.
 */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');

  return `v1,${signature}`;
}
