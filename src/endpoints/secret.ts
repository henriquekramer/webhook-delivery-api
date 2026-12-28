import { randomBytes } from 'node:crypto';

/** Formato do Standard Webhooks, que as bibliotecas de quem recebe já sabem ler. */
export function generateSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}
