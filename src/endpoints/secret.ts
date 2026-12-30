import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Vai no começo do texto gravado, para permitir trocar o método um dia. */
const VERSION = 'v1';

/** Formato do Standard Webhooks, que as bibliotecas de quem recebe já sabem ler. */
export function generateSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}

/** Diz se o segredo foi gravado antes de existir a cifra. */
export const isReadable = (stored: string): boolean => stored.startsWith('whsec_');

/** Cifra o segredo para guardar no banco: `v1.<iv>.<tag>.<texto cifrado>`. */
export function encryptSecret(secret: string, key: Buffer): string {
  // Um iv novo a cada vez: repetir o mesmo com a mesma chave quebra a proteção do GCM.
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  const text = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);

  const parts = [iv, cipher.getAuthTag(), text].map((part) => part.toString('base64url'));
  return [VERSION, ...parts].join('.');
}

/** Devolve o segredo original. Lança se a chave for outra ou se o valor tiver sido alterado. */
export function decryptSecret(stored: string, key: Buffer): string {
  if (isReadable(stored)) {
    throw new Error('Segredo de destino sem cifra no banco. Rode: npm run secrets:encrypt');
  }

  const [version, iv = '', tag = '', text = ''] = stored.split('.');
  if (version !== VERSION) throw new Error('Segredo de destino em um formato desconhecido.');

  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'), {
      authTagLength: TAG_BYTES,
    });
    // O tag é a prova de que ninguém mexeu no texto. Quem o confere é o final().
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return decipher.update(text, 'base64url', 'utf8') + decipher.final('utf8');
  } catch {
    throw new Error('Não foi possível decifrar o segredo de um destino. Confira a SECRETS_KEY.');
  }
}
