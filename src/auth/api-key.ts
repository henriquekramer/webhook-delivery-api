import { createHash, randomBytes } from 'node:crypto';

/** O prefixo permite reconhecer uma chave que vazou em um log ou repositório. */
export function generateApiKey(): string {
  return `whk_${randomBytes(32).toString('base64url')}`;
}

/** SHA-256 basta porque a chave é aleatória e longa. Para senhas de pessoas, seria bcrypt. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}
