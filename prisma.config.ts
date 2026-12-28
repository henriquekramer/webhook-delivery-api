import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Vazio é aceito porque o `prisma generate` não usa o banco.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
