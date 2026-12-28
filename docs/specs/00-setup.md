# Fase 0 — Setup

**Objetivo:** API Fastify rodando, com `GET /health`, variáveis de ambiente validadas e um PostgreSQL local pronto para a fase 1.

**Desenho:** [docs/DESIGN.md](../DESIGN.md). **Branch:** `chore/setup`.

**Abordagem:** `buildApp()` monta uma instância nova do Fastify a cada chamada, sem abrir porta. O servidor chama uma vez, e cada teste cria a sua, sem dividir estado. A conexão com o banco fica para a fase 1; aqui ele só sobe.

## Regras gerais

- Node 24 roda `.ts` direto, sem build: imports relativos terminam em `.ts`, tipos com `import type`, nada de `enum` ou `namespace`.
- Código e rotas em inglês; mensagens e documentação em português.
- `process.env` só é lido em `src/server.ts`, que o entrega ao `loadEnv`.
- TypeScript fixo em `~6.0`, a versão já usada com o typescript-eslint.

## Arquivos ao final

```
src/app.ts               monta o Fastify, sem listen
src/env.ts               schema e leitura das variáveis de ambiente
src/server.ts            sobe a API e a encerra
tests/app.test.ts
tests/env.test.ts
docker-compose.yml       PostgreSQL local
package.json  tsconfig.json  eslint.config.js  vitest.config.ts
.nvmrc  .prettierrc.json  .prettierignore  .env.example  CLAUDE.md  README.md
```

---

## Tarefa 1: projeto e `GET /health`

**Produz:** `buildApp(options?: FastifyServerOptions): FastifyInstance`, em `src/app.ts`.

- [x] `package.json` com `"type": "module"`, `engines.node` `>=24` e os scripts `typecheck`, `lint`, `format`, `format:check`, `test` e `test:watch`. `.nvmrc` com `24`.
- [x] Instalar `fastify`; em desenvolvimento, `typescript`, `@types/node`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `globals` e `prettier`.
- [x] `tsconfig.json` com `strict`, `noUncheckedIndexedAccess`, `noEmit`, `erasableSyntaxOnly`, `verbatimModuleSyntax` e `allowImportingTsExtensions`.
- [x] Testes em `tests/app.test.ts`, com o `inject()` do Fastify, que simula a requisição sem abrir porta:

```ts
it('GET /health responde ok', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok' });
});

it('rota inexistente responde 404', async () => {
  const res = await app.inject({ method: 'GET', url: '/nao-existe' });
  expect(res.statusCode).toBe(404);
});
```

- [x] Rodar `npm test`: falha porque `src/app.ts` não existe.
- [x] Implementar `buildApp` com a rota `/health`.
- [x] `CLAUDE.md` curto: aponta para o desenho e as specs, lista as regras gerais e o comando de verificação.
- [x] Verificar: `npm run typecheck && npm run lint && npm run format:check && npm test` passa.
- [x] Commit: `feat: projeto Fastify com health check`.

## Tarefa 2: variáveis de ambiente e servidor

**Consome:** `buildApp`.
**Produz:** `type Env`; `loadEnv(source: Record<string, string | undefined>): Env`, em `src/env.ts`.

| Variável | Regra | Padrão |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test` ou `production` | `development` |
| `HOST` | texto não vazio | `127.0.0.1` |
| `PORT` | inteiro de 1 a 65535 | `3000` |

- [ ] Instalar `zod` e, em desenvolvimento, `pino-pretty`.
- [ ] Testes em `tests/env.test.ts`:

```ts
it('usa os padrões quando nada é informado', () => {
  expect(loadEnv({})).toEqual({ NODE_ENV: 'development', HOST: '127.0.0.1', PORT: 3000 });
});

it('converte PORT para número', () => {
  expect(loadEnv({ PORT: '8080' }).PORT).toBe(8080);
});

it.each(['abc', '', '0', '65536', '3000.5'])('recusa PORT=%j', (PORT) => {
  expect(() => loadEnv({ PORT })).toThrow(/PORT/);
});

it('recusa NODE_ENV desconhecido', () => {
  expect(() => loadEnv({ NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
});
```

- [ ] Rodar `npm test`: falha porque `src/env.ts` não existe.
- [ ] Implementar `loadEnv`, que lança um erro começando por `Variáveis de ambiente inválidas:` e listando cada campo.
- [ ] Implementar `src/server.ts`: lê o ambiente, chama `buildApp` e `listen({ host, port })`. Ambiente inválido ou porta ocupada mostra o erro e termina com código 1. `SIGINT` e `SIGTERM` chamam `app.close()`, que espera as requisições em andamento.
- [ ] Log do Fastify legível em `development` (`pino-pretty`) e em JSON em `production`.
- [ ] Scripts `dev` (`node --env-file-if-exists=.env --watch src/server.ts`) e `start` (`node src/server.ts`). `.env.example` com as três variáveis.
- [ ] Verificar: `curl http://127.0.0.1:3000/health` responde ok; `PORT=abc npm start` e uma segunda API na mesma porta terminam com código 1 e mensagem clara; `kill -TERM` encerra com código 0.
- [ ] Commit: `feat: servidor com configuração validada`.

## Tarefa 3: PostgreSQL local e README

- [ ] `docker-compose.yml` com o serviço `postgres`: imagem `postgres:18-alpine`, banco `webhooks`, porta 5432 só em `127.0.0.1`, volume nomeado `postgres-data` em `/var/lib/postgresql` e healthcheck com `pg_isready`.
- [ ] Verificar: `docker compose up -d --wait` termina sem erro. Criar uma tabela pelo `psql`, rodar `docker compose down` e `up` de novo, confirmar que ela continua lá e apagá-la.
- [ ] `README.md`: o que é o projeto, stack, como rodar, scripts e link para o desenho.
- [ ] Verificar de novo o comando completo da tarefa 1.
- [ ] Commit: `chore: postgres local e README`. Push e PR para `main`.

---

## Pontos de atenção

1. `PORT` inválida ou vazia no `.env` impede a subida com mensagem clara (tarefa 2).
2. Porta já ocupada por outro projeto: erro visível e código 1, em vez de a API parecer no ar (tarefa 2).
3. O Fastify escuta só na própria máquina por padrão, ao contrário do Express. Dentro de um container isso o deixaria inacessível, por isso `HOST` é configurável (tarefa 2).
4. A imagem do PostgreSQL 18 mudou a pasta dos dados: o volume vai em `/var/lib/postgresql`, não mais em `/var/lib/postgresql/data` (tarefa 3).
5. O banco local usa senha simples, então não fica exposto na rede (tarefa 3).

## Pronto quando

- `npm run dev` responde `{ "status": "ok" }` em `http://127.0.0.1:3000/health`.
- Typecheck, lint, formatação e testes passam.
- O PostgreSQL sobe com `docker compose up -d --wait`.
