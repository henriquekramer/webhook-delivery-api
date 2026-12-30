import { randomBytes } from 'node:crypto';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApplication } from '../src/auth/applications.ts';
import { deliver as deliverWith } from '../src/deliveries/deliver.ts';
import { encryptSecret, generateSecret } from '../src/endpoints/secret.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';
import { secretsKey } from './secrets-key.ts';

const log = pino({ level: 'silent' });
const UNKNOWN_ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';

/** Os destinos dos testes ficam nesta máquina. */
const deliver = (id: string) => deliverWith(db, id, log, { secretsKey, allowPrivate: true });

let destination: Destination;

beforeEach(async () => {
  destination = await startDestination();
});

afterEach(() => destination.close());

/** Uma entrega pendente para o destino dos testes. */
async function createDelivery(path = '/', active = true) {
  const { id: applicationId } = await createApplication(db, 'Loja');
  const endpoint = await db.endpoint.create({
    data: {
      applicationId,
      url: destination.url + path,
      eventTypes: ['order.paid'],
      secret: encryptSecret(generateSecret(), secretsKey),
      active,
    },
  });

  return db.delivery.create({
    data: {
      endpoint: { connect: { id: endpoint.id } },
      event: { create: { applicationId, type: 'order.paid', data: { orderId: 42 } } },
    },
    include: { event: true },
  });
}

const find = (id: string) =>
  db.delivery.findUniqueOrThrow({
    where: { id },
    include: { attempts: { orderBy: { number: 'asc' } } },
  });

/** Adianta a próxima tentativa, para o teste não esperar. */
const makeDue = (id: string) =>
  db.delivery.update({ where: { id }, data: { nextAttemptAt: new Date() } });

it('envia o evento e marca a entrega como feita', async () => {
  const { id, event } = await createDelivery();

  expect(await deliver(id)).toBeNull();

  expect(await find(id)).toMatchObject({
    status: 'delivered',
    finishedAt: expect.any(Date),
    nextAttemptAt: null,
    attempts: [
      {
        number: 1,
        responseStatus: 200,
        error: null,
        durationMs: expect.any(Number),
        attemptedAt: expect.any(Date),
      },
    ],
  });
  const [request] = destination.received;
  expect(request?.headers['webhook-id']).toBe(event.id);
  expect(JSON.parse(request!.body)).toEqual({
    type: 'order.paid',
    timestamp: event.createdAt.toISOString(),
    data: { orderId: 42 },
  });
});

it('espera mais a cada falha e desiste depois da quinta tentativa', async () => {
  const { id, event } = await createDelivery('/500');

  for (const minutes of [1, 5, 30, 120]) {
    const next = await deliver(id);

    expect((next!.getTime() - Date.now()) / 60_000).toBeCloseTo(minutes, 1);
    expect(await find(id)).toMatchObject({
      status: 'pending',
      nextAttemptAt: next,
      finishedAt: null,
    });
    await makeDue(id);
  }

  expect(await deliver(id)).toBeNull();

  const delivery = await find(id);
  expect(delivery).toMatchObject({
    status: 'failed',
    nextAttemptAt: null,
    finishedAt: expect.any(Date),
  });
  expect(delivery.attempts.map(({ number, responseStatus }) => [number, responseStatus])).toEqual(
    [1, 2, 3, 4, 5].map((number) => [number, 500]),
  );
  // É pelo id repetido que o destino reconhece o mesmo aviso.
  expect(destination.received.map(({ headers }) => headers['webhook-id'])).toEqual(
    Array(5).fill(event.id),
  );
});

it('termina quando o destino volta', async () => {
  const { id } = await createDelivery('/recovers');

  await deliver(id);
  await makeDue(id);
  await deliver(id);

  const delivery = await find(id);
  expect(delivery.status).toBe('delivered');
  expect(delivery.attempts.map(({ responseStatus }) => responseStatus)).toEqual([503, 200]);
});

it('registra o motivo quando o destino não responde', async () => {
  const { id } = await createDelivery();
  await destination.close();

  await deliver(id);
  destination = await startDestination();

  expect((await find(id)).attempts).toMatchObject([
    { responseStatus: null, error: 'ECONNREFUSED' },
  ]);
});

it('não envia antes da hora marcada', async () => {
  const { id } = await createDelivery('/500');
  const next = await deliver(id);

  expect(await deliver(id)).toEqual(next);

  expect(destination.received).toHaveLength(1);
  expect((await find(id)).attempts).toHaveLength(1);
});

it('desiste sem enviar quando o destino foi desativado', async () => {
  const { id } = await createDelivery('/', false);

  expect(await deliver(id)).toBeNull();

  expect(await find(id)).toMatchObject({
    status: 'failed',
    finishedAt: expect.any(Date),
    nextAttemptAt: null,
    attempts: [{ number: 1, responseStatus: null, error: 'ENDPOINT_DISABLED', durationMs: 0 }],
  });
  expect(destination.received).toHaveLength(0);
});

it('não envia de novo uma entrega concluída', async () => {
  const { id } = await createDelivery();

  await deliver(id);
  expect(await deliver(id)).toBeNull();

  expect(destination.received).toHaveLength(1);
});

it('ignora uma entrega que não existe', async () => {
  expect(await deliver(UNKNOWN_ID)).toBeNull();

  expect(destination.received).toHaveLength(0);
});

it('por padrão, não envia para endereço interno, e tenta de novo como em outra falha', async () => {
  const { id } = await createDelivery();

  expect(await deliverWith(db, id, log, { secretsKey })).toEqual(expect.any(Date));

  expect(await find(id)).toMatchObject({
    status: 'pending',
    attempts: [{ responseStatus: null, error: 'BLOCKED_ADDRESS' }],
  });
  expect(destination.received).toHaveLength(0);
});

it('com a SECRETS_KEY errada, lança erro sem gastar tentativa nem mostrar o segredo', async () => {
  const { id } = await createDelivery();
  const wrongKey = { secretsKey: randomBytes(32), allowPrivate: true };

  await expect(deliverWith(db, id, log, wrongKey)).rejects.toThrow('SECRETS_KEY');

  expect(await find(id)).toMatchObject({ status: 'pending', cycleAttempts: 0, attempts: [] });
  expect(destination.received).toHaveLength(0);
});

it('no limite do destino, adia o envio sem gastar tentativa', async () => {
  const { id, endpointId } = await createDelivery();
  const before = await find(id);
  const slot = new Date(Date.now() + 1000);
  const reserve = vi.fn(async () => slot);

  const next = await deliverWith(db, id, log, { secretsKey, allowPrivate: true, reserve });

  expect(next).toEqual(slot);
  expect(reserve).toHaveBeenCalledWith(endpointId);
  expect(await find(id)).toEqual(before);
  expect(destination.received).toHaveLength(0);
});

it('não ocupa o limite quando não vai enviar nada', async () => {
  const reserve = vi.fn(async () => null);
  const options = { secretsKey, allowPrivate: true, reserve };
  const disabled = await createDelivery('/', false);
  const early = await createDelivery();
  await db.delivery.update({
    where: { id: early.id },
    data: { nextAttemptAt: new Date(Date.now() + 60_000) },
  });

  await deliverWith(db, disabled.id, log, options);
  await deliverWith(db, early.id, log, options);

  expect(reserve).not.toHaveBeenCalled();
});
