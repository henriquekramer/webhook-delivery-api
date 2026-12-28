import { hasZodFastifySchemaValidationErrors } from '@fastify/type-provider-zod';
import { Prisma } from '../generated/client.ts';
import { AppError, type ErrorDetail } from './app-error.ts';

export type ErrorBody = { error: { code: string; message: string; details?: ErrorDetail[] } };
export type ErrorResponse = { status: number; body: ErrorBody };

const INVALID_JSON = new AppError(400, 'INVALID_JSON', 'Corpo da requisição não é um JSON válido.');

const FASTIFY_ERRORS: Record<string, AppError> = {
  FST_ERR_CTP_INVALID_JSON_BODY: INVALID_JSON,
  FST_ERR_CTP_EMPTY_JSON_BODY: INVALID_JSON,
  FST_ERR_CTP_BODY_TOO_LARGE: new AppError(
    413,
    'PAYLOAD_TOO_LARGE',
    'Corpo da requisição é grande demais.',
  ),
  FST_ERR_CTP_INVALID_MEDIA_TYPE: new AppError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Envie o corpo em JSON.',
  ),
};

const PRISMA_ERRORS: Record<string, AppError> = {
  P2002: new AppError(409, 'CONFLICT', 'Registro já existe.'),
  P2025: new AppError(404, 'NOT_FOUND', 'Recurso não encontrado.'),
};

const INTERNAL_ERROR = new AppError(500, 'INTERNAL_ERROR', 'Erro interno do servidor.');

/** Traduz qualquer erro para a resposta. O que não for previsto vira um 500 genérico. */
export function toErrorResponse(error: unknown): ErrorResponse {
  const { status, code, message, details } = toAppError(error);

  return { status, body: { error: { code, message, ...(details && { details }) } } };
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return PRISMA_ERRORS[error.code] ?? INTERNAL_ERROR;
  }

  if (hasZodFastifySchemaValidationErrors(error)) {
    const details = error.validation.map(({ instancePath, message }) => ({
      path: toFieldPath(instancePath),
      message: message ?? 'Invalid input',
    }));
    return new AppError(400, 'VALIDATION_ERROR', 'Dados inválidos.', details);
  }

  if (isFastifyError(error)) {
    const known = FASTIFY_ERRORS[error.code];
    if (known) return known;

    if (error.statusCode >= 400 && error.statusCode < 500) {
      return new AppError(error.statusCode, 'BAD_REQUEST', 'Requisição inválida.');
    }
  }

  return INTERNAL_ERROR;
}

/** De `/kid/n` para `kid.n`. O corpo inteiro (`/`) vira texto vazio. */
function toFieldPath(instancePath: string): string {
  return instancePath.split('/').filter(Boolean).join('.');
}

/** Só o código `FST_` garante a origem: erros de outras bibliotecas também têm `statusCode`. */
function isFastifyError(error: unknown): error is Error & { code: string; statusCode: number } {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('FST_') &&
    'statusCode' in error &&
    typeof error.statusCode === 'number'
  );
}
