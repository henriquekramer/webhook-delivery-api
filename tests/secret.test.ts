import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateSecret } from '../src/endpoints/secret.ts';

const key = randomBytes(32);
const secret = generateSecret();

it('decifra o que cifrou', () => {
  expect(decryptSecret(encryptSecret(secret, key), key)).toBe(secret);
});

it('não deixa o segredo à vista', () => {
  const stored = encryptSecret(secret, key);

  expect(stored).toMatch(/^v1(\.[A-Za-z0-9_-]+){3}$/);
  expect(stored).not.toContain('whsec_');
});

it('gera um texto diferente a cada vez, para não revelar segredos iguais', () => {
  expect(encryptSecret(secret, key)).not.toBe(encryptSecret(secret, key));
});

it('recusa outra chave', () => {
  const stored = encryptSecret(secret, key);

  expect(() => decryptSecret(stored, randomBytes(32))).toThrow('SECRETS_KEY');
});

it.each([1, 2, 3])('recusa um valor alterado na parte %i', (index) => {
  const parts = encryptSecret(secret, key).split('.');
  parts[index] = (parts[index]!.startsWith('A') ? 'B' : 'A') + parts[index]!.slice(1);

  expect(() => decryptSecret(parts.join('.'), key)).toThrow('SECRETS_KEY');
});

it('recusa um código de autenticação encurtado, mais fácil de adivinhar', () => {
  const [version, iv, tag, text] = encryptSecret(secret, key).split('.');
  const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');

  expect(() => decryptSecret([version, iv, short, text].join('.'), key)).toThrow('SECRETS_KEY');
});

it.each(['', 'v2.a.b.c', 'v1.a'])('recusa o formato %j', (stored) => {
  expect(() => decryptSecret(stored, key)).toThrow();
});

it('avisa como resolver quando o segredo ainda não foi cifrado, sem mostrá-lo', () => {
  expect(() => decryptSecret(secret, key)).toThrow('npm run secrets:encrypt');
  expect(() => decryptSecret(secret, key)).not.toThrow(secret);
});
