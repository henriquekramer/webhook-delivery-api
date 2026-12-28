import { errorCodes } from 'fastify';
import { expect, it } from 'vitest';
import { AppError } from '../src/errors/app-error.ts';
import { toErrorResponse } from '../src/errors/error-response.ts';
import { Prisma } from '../src/generated/client.ts';

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('mensagem interna', { code, clientVersion: '7' });

it.each([
  [
    'JSON malformado',
    new errorCodes.FST_ERR_CTP_INVALID_JSON_BODY(),
    400,
    'INVALID_JSON',
    'Corpo da requisição não é um JSON válido.',
  ],
  [
    'JSON vazio',
    new errorCodes.FST_ERR_CTP_EMPTY_JSON_BODY(),
    400,
    'INVALID_JSON',
    'Corpo da requisição não é um JSON válido.',
  ],
  [
    'corpo grande demais',
    new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE(),
    413,
    'PAYLOAD_TOO_LARGE',
    'Corpo da requisição é grande demais.',
  ],
  [
    'corpo que não é JSON',
    new errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE('text/xml'),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Envie o corpo em JSON.',
  ],
  [
    'outro erro 4xx do Fastify',
    new errorCodes.FST_ERR_BAD_URL('/%zz'),
    400,
    'BAD_REQUEST',
    'Requisição inválida.',
  ],
  ['valor repetido no banco', prismaError('P2002'), 409, 'CONFLICT', 'Registro já existe.'],
  ['registro inexistente', prismaError('P2025'), 404, 'NOT_FOUND', 'Recurso não encontrado.'],
  ['outro erro do banco', prismaError('P2010'), 500, 'INTERNAL_ERROR', 'Erro interno do servidor.'],
  ['valor que não é um Error', 'falhou', 500, 'INTERNAL_ERROR', 'Erro interno do servidor.'],
])('traduz %s', (_name, error, status, code, message) => {
  expect(toErrorResponse(error)).toEqual({ status, body: { error: { code, message } } });
});

it('mantém o que o AppError informa', () => {
  const details = [{ path: 'url', message: 'inválida' }];

  expect(toErrorResponse(new AppError(409, 'CONFLICT', 'Já entregue.', details))).toEqual({
    status: 409,
    body: { error: { code: 'CONFLICT', message: 'Já entregue.', details } },
  });
});

it('não vaza a mensagem de um erro inesperado', () => {
  const { status, body } = toErrorResponse(new Error('senha do banco'));

  expect(status).toBe(500);
  expect(JSON.stringify(body)).not.toContain('senha do banco');
});

it('não confia no status de um erro que não é do Fastify', () => {
  const error = Object.assign(new Error('outra API respondeu 404'), { statusCode: 404 });

  expect(toErrorResponse(error).status).toBe(500);
});
