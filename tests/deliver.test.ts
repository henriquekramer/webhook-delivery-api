import { pino } from 'pino';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApplication } from '../src/auth/applications.ts';
import { deliver } from '../src/deliveries/deliver.ts';
import { db } from './db.ts';
import { startDestination, type Destination } from './destination.ts';

const log = pino({ level: 'silent' });
const UNKNOWN_ID = '01a2bcf4-883c-71fb-97cd-b63574179a6c';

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
      secret: 'whsec_c2VncmVkbw==',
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

const find = (id: string) => db.delivery.findUniqueOrThrow({ where: { id } });

it('envia o evento e marca a entrega como feita', async () => {
  const { id, event } = await createDelivery();

  await deliver(db, id, log);

  expect(await find(id)).toMatchObject({ status: 'delivered', finishedAt: expect.any(Date) });
  const [request] = destination.received;
  expect(request?.headers['webhook-id']).toBe(event.id);
  expect(JSON.parse(request!.body)).toEqual({
    type: 'order.paid',
    timestamp: event.createdAt.toISOString(),
    data: { orderId: 42 },
  });
});

it('marca como falha quando o destino responde com erro', async () => {
  const { id } = await createDelivery('/500');

  await deliver(db, id, log);

  expect(await find(id)).toMatchObject({ status: 'failed', finishedAt: expect.any(Date) });
});

it('não envia para um destino desativado depois do evento', async () => {
  const { id } = await createDelivery('/', false);

  await deliver(db, id, log);

  expect(await find(id)).toMatchObject({ status: 'failed', finishedAt: expect.any(Date) });
  expect(destination.received).toHaveLength(0);
});

it('não envia de novo uma entrega concluída', async () => {
  const { id } = await createDelivery();

  await deliver(db, id, log);
  await deliver(db, id, log);

  expect(destination.received).toHaveLength(1);
});

it('ignora uma entrega que não existe', async () => {
  await deliver(db, UNKNOWN_ID, log);

  expect(destination.received).toHaveLength(0);
});
