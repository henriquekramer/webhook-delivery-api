import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { send } from '../src/deliveries/send.ts';
import { generateSecret } from '../src/endpoints/secret.ts';

const secret = generateSecret();
const body = JSON.stringify({ type: 'order.paid', data: { cliente: 'João' } });

let receiver: ChildProcess;
let output: string;

afterEach(() => receiver.kill());

function start(...args: string[]) {
  output = '';
  receiver = spawn(process.execPath, ['scripts/receiver.ts', ...args]);
  receiver.stdout!.on('data', (chunk) => (output += chunk));
  receiver.stderr!.on('data', (chunk) => (output += chunk));
}

/** Sobe o destino em uma porta livre e devolve a URL que ele mostra. */
async function startReceiver(...args: string[]): Promise<string> {
  start(secret, '--port', '0', ...args);
  return vi.waitFor(() => {
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
    if (!url) throw new Error(`O destino não subiu: ${output}`);
    return url;
  }, 5000);
}

it('confere a assinatura e mostra o que chegou', async () => {
  const url = await startReceiver();

  expect(await send({ url, secret, id: 'evento-1', body }, { allowPrivate: true })).toMatchObject({
    status: 200,
  });

  await vi.waitFor(() => expect(output).toContain('João'));
  expect(output).toContain('order.paid');
  expect(output).toContain('evento-1');
});

it('responde 401 quando a assinatura não confere e continua no ar', async () => {
  const url = await startReceiver();

  const forged = await send(
    { url, secret: generateSecret(), id: 'evento-1', body },
    { allowPrivate: true },
  );
  expect(forged).toMatchObject({ status: 401 });
  await vi.waitFor(() => expect(output).toContain('Recusado'));
  expect(output).not.toContain('João');

  expect((await fetch(url)).status).toBe(401);
  expect(await send({ url, secret, id: 'evento-2', body }, { allowPrivate: true })).toMatchObject({
    status: 200,
  });
});

it('responde sempre com o status pedido', async () => {
  const url = await startReceiver('--status', '500');

  expect(await send({ url, secret, id: 'evento-1', body }, { allowPrivate: true })).toMatchObject({
    status: 500,
  });
  await vi.waitFor(() => expect(output).toContain('order.paid'));
});

it.each([
  ['sem segredo', []],
  ['com a API key no lugar do segredo', ['whk_abc']],
  ['com um segredo incompleto', ['whsec_...']],
  ['com um status inválido', [secret, '--status', 'abc']],
  ['com uma opção desconhecida', [secret, '--stauts', '500']],
])('%s, mostra como usar e termina', async (_name, args) => {
  start(...args);
  const [code] = await once(receiver, 'close');

  expect(code).toBe(1);
  expect(output).toMatch(/^Uso: npm run receiver/);
});
