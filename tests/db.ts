import { afterAll, beforeEach, inject } from 'vitest';
import { createDb } from '../src/db.ts';

/** Banco dos testes. Importar este arquivo já liga a limpeza entre eles. */
export const db = createDb(inject('databaseUrl'));

beforeEach(async () => {
  // Tudo pertence a uma aplicação, então o CASCADE esvazia as outras tabelas.
  await db.$executeRaw`TRUNCATE applications CASCADE`;
});

afterAll(() => db.$disconnect());
