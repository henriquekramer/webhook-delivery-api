import { createApplication } from '../src/auth/applications.ts';
import { assertDbConnection, createDb } from '../src/db.ts';
import { loadEnv } from '../src/env.ts';

// Junta tudo, para o nome funcionar também sem aspas.
const name = process.argv.slice(2).join(' ').trim();

if (!name) {
  console.error('Uso: npm run app:create -- "Nome da aplicação"');
  process.exit(1);
}

const db = createDb(loadEnv(process.env).DATABASE_URL);

try {
  await assertDbConnection(db);
  const application = await createApplication(db, name);

  console.log(`Aplicação criada: ${application.name}`);
  console.log(`Id:      ${application.id}`);
  console.log(`API key: ${application.apiKey}`);
  console.log('\nGuarde a chave agora: ela não será exibida de novo.');
} finally {
  await db.$disconnect();
}
