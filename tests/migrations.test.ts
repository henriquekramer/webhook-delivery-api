import { spawnSync } from 'node:child_process';
import { expect, inject, it } from 'vitest';

it('as migrations criam exatamente o que o schema.prisma descreve', () => {
  // O banco dos testes foi criado só pelas migrations. Compara com o schema.
  const { status, stdout, stderr } = spawnSync(
    'node_modules/.bin/prisma',
    [
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--exit-code',
    ],
    { env: { ...process.env, DATABASE_URL: inject('databaseUrl') }, encoding: 'utf8' },
  );

  // 0: iguais. 2: falta uma migration, e o stdout mostra o quê. 1: o comando falhou.
  expect(status, stdout + stderr).toBe(0);
});
