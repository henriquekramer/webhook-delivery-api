# Fase 1 — Fundação

**Objetivo:** a API conectada ao PostgreSQL pelo Prisma, com validação das requisições, um formato único de erro, documentação no Swagger e CI. Nenhuma rota de negócio ainda.

**Desenho:** [docs/DESIGN.md](../DESIGN.md). **Branch:** `feat/foundation`.

**Abordagem:** validação e erros são configurados uma vez no `buildApp`, e valem para toda rota futura. As rotas passam a viver em plugins do Fastify, um por pasta. O `buildApp` só recebe o banco na fase 2, quando a primeira rota precisar dele.

## Regras gerais

- As da fase 0, mais: erros sempre em `{ error: { code, message, details } }`, com `details` só quando houver.
- `message` em português. As mensagens de cada campo em `details` são as do Zod, em inglês.
- Prisma fixo na versão 7: `prisma@7`, `@prisma/client@7` e `@prisma/adapter-pg@7`.
- O cliente gerado fica em `src/generated/`, fora do Git, e é refeito no `postinstall`.
- Testes usam um PostgreSQL do Testcontainers. O endereço vem sempre do container, nunca do `.env`.

## Arquivos

```
prisma/schema.prisma              tabelas
prisma/migrations/                migrations versionadas
prisma.config.ts                  onde estão o schema, as migrations e o banco
src/db.ts                         cliente do Prisma e verificação da conexão
src/env.ts                        + DATABASE_URL
src/server.ts                     + verifica o banco ao subir e o fecha ao encerrar
src/app.ts                        + validação, erros, Swagger e registro das rotas
src/health/routes.ts              GET /health, agora em um plugin
src/errors/app-error.ts           erro previsto, com status e código
src/errors/error-response.ts      traduz qualquer erro para status e corpo
src/docs.ts                       configuração do Swagger
tests/global-setup.ts             sobe o PostgreSQL e aplica as migrations
tests/db.ts                       cliente dos testes, com a limpeza entre eles
tests/migrations.test.ts          migrations iguais ao schema
.github/workflows/ci.yml
```

---

## Tarefa 1: Prisma e o banco

**Produz:** `DATABASE_URL` em `Env`; `createDb(url: string): PrismaClient` e `assertDbConnection(db: PrismaClient): Promise<void>`, em `src/db.ts`.

- [x] Instalar o Prisma 7, `pg` e `@testcontainers/postgresql`.
- [x] `schema.prisma` com o gerador `prisma-client` (saída em `src/generated`, `importFileExtension = "ts"`) e o modelo `Application`: `id` (UUID v7), `name`, `apiKeyHash` (único) e `createdAt`. Tabela `applications`, colunas em `snake_case`, data com fuso.
- [x] Scripts `db:generate`, `db:migrate` (`migrate dev`), `db:deploy` (`migrate deploy`) e `db:studio`, lendo o `.env`. `postinstall` com `prisma generate`.
- [x] Testes em `tests/env.test.ts`. `DATABASE_URL` é obrigatória, então os testes atuais passam a informá-la:

```ts
it.each([undefined, '', 'localhost:5432/app', 'mongodb://localhost/app'])(
  'recusa DATABASE_URL=%j',
  (DATABASE_URL) => {
    expect(() => loadEnv({ DATABASE_URL })).toThrow(/DATABASE_URL/);
  },
);
```

- [x] Testes em `tests/db.test.ts`:

```ts
it('grava e lê uma aplicação', async () => {
  const created = await db.application.create({ data: { name: 'Loja', apiKeyHash: 'a' } });
  expect(await db.application.findUnique({ where: { id: created.id } })).toEqual(created);
});

it('começa cada teste com as tabelas vazias', async () => {
  expect(await db.application.count()).toBe(0);
});

it('acusa banco fora do ar', async () => {
  const offline = createDb('postgresql://postgres:postgres@127.0.0.1:1/webhooks');
  await expect(assertDbConnection(offline)).rejects.toThrow();
});
```

- [x] Rodar `npm test` e ver falhar.
- [x] `tests/global-setup.ts` sobe o `postgres:18-alpine`, roda `prisma migrate deploy` e entrega o endereço aos testes com `provide`. `tests/db.ts` esvazia as tabelas antes de cada teste. `fileParallelism: false`, porque os arquivos dividem o mesmo banco.
- [x] Implementar `createDb` com o `PrismaPg`, com limite de 5 segundos para conectar. `assertDbConnection` faz um `SELECT 1`: o `$connect()` do Prisma 7 não acusa banco fora do ar.
- [x] `server.ts`: verifica o banco antes do `listen` e o desconecta depois do `app.close()`.
- [x] Criar a primeira migration com `npm run db:migrate -- --name init`.
- [x] Verificar: com o banco no ar, a API sobe; com ele parado, termina com código 1 em poucos segundos e mensagem clara.
- [x] Commit: `feat: conexão com o PostgreSQL`.

## Tarefa 2: formato único de erro

**Produz:** `class AppError extends Error { status; code; details? }`; `toErrorResponse(error: unknown): { status: number; body: ErrorBody }`.

| Situação | Status | `code` | `message` |
| --- | --- | --- | --- |
| `AppError` | o dele | o dele | a dele |
| Rota inexistente | 404 | `NOT_FOUND` | Rota não encontrada. |
| Valor repetido no banco (`P2002`) | 409 | `CONFLICT` | Registro já existe. |
| Registro inexistente ao editar (`P2025`) | 404 | `NOT_FOUND` | Recurso não encontrado. |
| JSON malformado ou vazio | 400 | `INVALID_JSON` | Corpo da requisição não é um JSON válido. |
| Corpo grande demais | 413 | `PAYLOAD_TOO_LARGE` | Corpo da requisição é grande demais. |
| Corpo que não é JSON | 415 | `UNSUPPORTED_MEDIA_TYPE` | Envie o corpo em JSON. |
| Outro erro 4xx do Fastify | o dele | `BAD_REQUEST` | Requisição inválida. |
| Qualquer outro erro | 500 | `INTERNAL_ERROR` | Erro interno do servidor. |

- [x] Testes unitários em `tests/error-response.test.ts`, um por linha da tabela, com exceção da rota inexistente, mais:

```ts
it('não vaza a mensagem de um erro inesperado', () => {
  const { status, body } = toErrorResponse(new Error('senha do banco'));
  expect(status).toBe(500);
  expect(JSON.stringify(body)).not.toContain('senha do banco');
});
```

- [x] Testes em `tests/errors.test.ts`, pela API: rota inexistente, corpo `{"a":` e `GET /%zz` respondem no formato novo.
- [x] Rodar e ver falhar.
- [x] Implementar e registrar com `setErrorHandler`, `setNotFoundHandler` e `frameworkErrors`. Este último é necessário porque uma URL malformada não passa pelo `setErrorHandler`. Só os erros 500 vão para o log como erro, com a causa completa.
- [x] Commit: `feat: formato único de erro`.

## Tarefa 3: validação com Zod

**Consome:** `toErrorResponse`.
**Produz:** rotas como plugins `FastifyPluginAsyncZod`; `healthRoutes`, em `src/health/routes.ts`.

- [x] Instalar `@fastify/type-provider-zod`.
- [x] Testes em `tests/validation.test.ts`, com uma rota que só existe no teste. O corpo tem `email` e `kid: { n: inteiro }`, e a resposta declara só `ok`:

```ts
it('responde 400 com o caminho de cada campo inválido', async () => {
  const res = await post({ email: 'x', kid: { n: 'a' } });
  expect(res.statusCode).toBe(400);
  expect(res.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Dados inválidos.' });
  expect(res.json().error.details.map((d: { path: string }) => d.path)).toEqual(['email', 'kid.n']);
});

it('não envia campo que a resposta não declara', async () => {
  // a rota devolve { ok: true, secret: '...' }
  const res = await post({ email: 'a@b.co', kid: { n: 1 } });
  expect(res.json()).toEqual({ ok: true });
});
```

- [x] Mais dois: requisição sem corpo responde 400 com `VALIDATION_ERROR`; resposta fora do formato declarado responde 500 com `INTERNAL_ERROR`.
- [x] Rodar e ver falhar.
- [x] Implementar os compiladores do Zod no `buildApp`, a linha `VALIDATION_ERROR` em `toErrorResponse` e mover `/health` para um plugin, com o formato da resposta declarado.
- [x] Commit: `feat: validação com Zod`.

## Tarefa 4: Swagger

**Produz:** `registerDocs(app: FastifyInstance): void`, em `src/docs.ts`.

- [x] Instalar `@fastify/swagger` e `@fastify/swagger-ui`.
- [x] Testes em `tests/docs.test.ts`: `GET /docs` responde 200 em HTML; `GET /docs/json` responde 200, com `info.title` igual a `Webhook Delivery API` e a rota `/health` em `paths`.
- [x] Rodar e ver falhar.
- [x] Implementar com o `jsonSchemaTransform`, que gera a documentação a partir dos mesmos schemas da validação. Registrar antes das rotas, senão elas não aparecem.
- [x] Commit: `feat: documentação no Swagger`.

## Tarefa 5: CI e README

- [x] `.github/workflows/ci.yml`, em PR e em push na `main`: Node do `.nvmrc`, `npm ci`, typecheck, lint, formatação e testes. O Testcontainers sobe o banco, então não há serviço de PostgreSQL no arquivo.
- [x] `tests/migrations.test.ts` confere que as migrations correspondem ao `schema.prisma`. Como teste, roda também na máquina de quem altera o schema, e não só no CI.
- [x] `README.md`: `DATABASE_URL`, migrations, `/docs`, formato de erro e testes precisando do Docker. Sai o aviso de que a API não se conecta ao banco.
- [x] `CLAUDE.md`: convenções de rotas, erros, banco e testes.
- [x] Rodar as verificações e seguir o README em uma cópia limpa.
- [x] Commit: `chore: CI e README`. Push, PR e CI verde.

---

## Pontos de atenção

1. Banco fora do ar: a API avisa e termina ao subir, em vez de falhar só na primeira requisição (tarefa 1).
2. Testes nunca tocam o banco de desenvolvimento (tarefa 1).
3. Erro inesperado não expõe detalhes internos na resposta (tarefa 2).
4. Campo esquecido na resposta, como um segredo, não sai da API se não estiver declarado (tarefa 3).
5. Schema alterado sem a migration correspondente é barrado no CI (tarefa 5).

## Pronto quando

- `npm run dev` conecta ao PostgreSQL e `http://127.0.0.1:3000/docs` abre.
- Qualquer erro responde no mesmo formato.
- O CI passa no PR.
