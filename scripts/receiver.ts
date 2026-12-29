import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { Webhook } from 'standardwebhooks';

// Um destino de teste: faz o que o sistema de quem recebe os avisos faria.
const { webhook, port, forcedStatus } = readArgs();

const server = createServer(async (request, response) => {
  let status = 200;

  try {
    // A assinatura cobre o texto exato que chegou, então a conferência vem antes do JSON.parse.
    const body = await text(request);
    const event = webhook.verify(body, request.headers as Record<string, string>) as {
      type: string;
      data: unknown;
    };

    console.log(`\n${event.type} — assinatura válida`);
    console.log(`webhook-id: ${request.headers['webhook-id']}`);
    console.log(JSON.stringify(event.data, null, 2));
  } catch (error) {
    status = 401;
    console.log(`\nRecusado: ${error instanceof Error ? error.message : error}`);
  }

  status = forcedStatus ?? status;
  console.log(`Resposta: ${status}`);
  response.writeHead(status).end();
});

server.listen(port, '127.0.0.1', () => {
  const { port } = server.address() as AddressInfo;
  console.log(`Esperando avisos em http://127.0.0.1:${port} (Ctrl+C para parar)`);
});

function readArgs(): { webhook: Webhook; port: number; forcedStatus: number | undefined } {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { status: { type: 'string' }, port: { type: 'string', default: '4000' } },
    });

    const [secret = ''] = positionals;
    if (!secret.startsWith('whsec_')) throw new Error('informe o segredo do destino, whsec_…');

    return {
      webhook: createWebhook(secret),
      port: toInteger('port', values.port, 0, 65535),
      forcedStatus: values.status ? toInteger('status', values.status, 200, 599) : undefined,
    };
  } catch (error) {
    console.error('Uso: npm run receiver -- <segredo> [--status 500] [--port 4000]');
    console.error(`Erro: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

function createWebhook(secret: string): Webhook {
  try {
    return new Webhook(secret);
  } catch {
    throw new Error('segredo incompleto; copie o valor inteiro do campo `secret`');
  }
}

function toInteger(name: string, value: string, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`--${name} deve ser um número entre ${min} e ${max}`);
  }
  return number;
}
