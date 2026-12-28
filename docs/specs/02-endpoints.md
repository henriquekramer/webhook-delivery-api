# Fase 2 — API key e destinos

**Objetivo:** cada aplicação se identifica por uma API key e cadastra as URLs que vão receber os seus eventos.

**Desenho:** [docs/DESIGN.md](../DESIGN.md), regras 1, 2 e 13. **Branch:** `feat/endpoints`.

**Abordagem:** as rotas protegidas são registradas dentro de um escopo do Fastify que exige a chave. O que está fora dele, como `/health` e `/docs`, continua aberto. Assim, uma rota nova dentro do escopo já nasce protegida.

## Regras gerais

- As das fases anteriores.
- `buildApp` passa a receber o banco: `buildApp({ db, logger })`.
- Toda consulta de rota protegida filtra por `applicationId`.
- Chave e segredo aparecem uma única vez, na criação, e nunca vão para o log.

## Arquivos

```
prisma/schema.prisma              + Endpoint
src/auth/api-key.ts               gera a chave e calcula o hash
src/auth/applications.ts          cria uma aplicação
src/auth/require-api-key.ts       exige a chave em um escopo
src/endpoints/schemas.ts          schemas de entrada e saída
src/endpoints/secret.ts           gera o segredo da assinatura
src/endpoints/routes.ts           rotas
src/errors/loggable-error.ts      tira do log os valores que o Prisma põe no erro
src/app.ts                        + db e o escopo protegido
src/docs.ts                       + API key na documentação
scripts/create-app.ts             cria uma aplicação pela linha de comando
tests/app.ts                      monta a API dos testes, com o banco
```

---

## Tarefa 1: criar uma aplicação

**Produz:** `generateApiKey(): string`; `hashApiKey(key: string): string`; `createApplication(db, name: string): Promise<{ id: string; name: string; apiKey: string }>`.

- A chave é `whk_` mais 32 bytes aleatórios em base64url. O hash é SHA-256 em hexadecimal.

- [x] Testes em `tests/applications.test.ts`:

```ts
it('guarda só o hash da chave', async () => {
  const { id, apiKey } = await createApplication(db, 'Loja');
  const saved = await db.application.findUniqueOrThrow({ where: { id } });

  expect(apiKey).toMatch(/^whk_[\w-]{43}$/);
  expect(saved.apiKeyHash).toBe(hashApiKey(apiKey));
  expect(JSON.stringify(saved)).not.toContain(apiKey);
});

it('gera uma chave diferente a cada vez', () => {
  expect(generateApiKey()).not.toBe(generateApiKey());
});
```

- [x] Rodar e ver falhar. Implementar.
- [x] `scripts/create-app.ts`, chamado por `npm run app:create -- "Loja do João"`: mostra o id e a chave, com o aviso de que ela não será exibida de novo. Sem nome, mostra como usar e termina com código 1. Incluir `scripts` no `tsconfig.json`.
- [x] Verificar: rodar o script e conferir no banco que só o hash foi gravado.
- [x] Commit: `feat: criação de aplicação com API key`.

## Tarefa 2: exigir a API key

**Consome:** `hashApiKey`, `createApplication`.
**Produz:** `requireApiKey(scope: FastifyInstance, db: PrismaClient): void`; `request.application: { id: string; name: string }` nas rotas protegidas; `buildApp(options: { db: PrismaClient; logger?: FastifyServerOptions['logger'] })`.

- A chave vem em `Authorization: Bearer <chave>`. É conferida no `onRequest`, antes de ler e validar o corpo.
- Sem cabeçalho, com formato errado ou com chave desconhecida, a resposta é a mesma: 401, `UNAUTHORIZED`, "API key ausente ou inválida.", com o cabeçalho `WWW-Authenticate: Bearer`.

- [x] Testes em `tests/auth.test.ts`, com uma rota que só existe no teste e devolve o nome da aplicação:

```ts
it.each([
  ['sem cabeçalho', undefined],
  ['sem Bearer', 'whk_abc'],
  ['outro esquema', 'Basic abc'],
  ['Bearer sem chave', 'Bearer '],
  ['chave desconhecida', 'Bearer whk_desconhecida'],
])('recusa %s', async (_name, authorization) => {
  const res = await get(authorization);
  expect(res.statusCode).toBe(401);
  expect(res.json().error).toEqual({
    code: 'UNAUTHORIZED',
    message: 'API key ausente ou inválida.',
  });
});

it('identifica a aplicação pela chave', async () => {
  const { apiKey } = await createApplication(db, 'Loja');
  const res = await get(`Bearer ${apiKey}`);
  expect(res.json()).toEqual({ name: 'Loja' });
});
```

- [x] Mais três: `/health`, `/docs` e `/docs/json` respondem 200 sem chave; corpo inválido sem chave responde 401, e não 400; a chave não aparece no log.
- [x] Rodar e ver falhar. Implementar.
- [x] `tests/app.ts` monta a API com o banco dos testes, e os testes existentes passam a usá-lo. `server.ts` entrega o banco ao `buildApp`.
- [x] Commit: `feat: autenticação por API key`.

## Tarefa 3: cadastrar e consultar destinos

**Produz:** modelo `Endpoint`; `POST /endpoints`, `GET /endpoints` e `GET /endpoints/:id`.

| Campo | Regra |
| --- | --- |
| `url` | `http` ou `https`, até 2048 caracteres, sem usuário e senha |
| `eventTypes` | de 1 a 50 tipos, sem repetição |
| cada tipo | minúsculas, números, `_` e ponto entre as partes, como `order.paid`; até 100 caracteres |

- Resposta: `id`, `url`, `eventTypes`, `active` e `createdAt`. Só o `POST` traz também o `secret`: `whsec_` mais 32 bytes em base64, no formato do Standard Webhooks.
- A lista vem do mais novo para o mais antigo, sem paginação: uma aplicação tem poucos destinos.
- A mesma URL pode ser cadastrada mais de uma vez; cada cadastro recebe as próprias entregas.

- [x] Modelo `Endpoint`, com relação para `Application` e índice em `application_id`. Migration `endpoints`.
- [x] Testes em `tests/endpoints.test.ts`, com duas aplicações, Loja e Outra:
  - o `POST` responde 201 com o segredo, no formato `^whsec_[A-Za-z0-9+/]{43}=$`, e o destino nasce ativo;
  - `GET /endpoints` e `GET /endpoints/:id` não trazem o segredo, nem o texto dele;
  - a Outra não vê o destino da Loja na lista e recebe 404 no detalhe, igual ao de um id que não existe;
  - id que não é UUID responde 400;
  - são recusados: `ftp://a.co`, `a.co`, `https://u:p@a.co`, lista vazia, tipo repetido, `Order.Paid` e `order..paid`.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: cadastro e consulta de destinos`.

## Tarefa 4: editar destinos e documentação

**Produz:** `PATCH /endpoints/:id`, com `url`, `eventTypes` e `active`, todos opcionais, mas ao menos um.

- [x] Testes: altera só o campo enviado; desativa e reativa; corpo vazio e corpo só com campo desconhecido respondem 400; a Outra recebe 404 e o destino da Loja continua igual; a resposta não traz o segredo.
- [x] Rodar e ver falhar. Implementar com o `applicationId` no `where` da própria atualização, em um comando só.
- [x] Swagger: botão para informar a API key, rotas abertas marcadas como tal e exemplos reais no corpo. Teste conferindo os três.
- [x] `README.md`: criar uma aplicação e cadastrar o primeiro destino com `curl`. `CLAUDE.md`: rotas protegidas e filtro por aplicação.
- [x] Verificar: seguir o exemplo do README com a API rodando.
- [x] Commit: `feat: edição de destinos`. Push, PR e CI verde.

---

## Pontos de atenção

1. Rota nova esquecida sem proteção: dentro do escopo, ela já exige a chave (tarefa 2).
2. Uma aplicação lendo ou alterando o destino de outra (tarefas 3 e 4).
3. Chave ou segredo aparecendo no log ou em uma consulta (tarefas 2 e 3).
4. URL com usuário e senha seria aceita aqui e falharia em toda entrega, porque o `fetch` a recusa (tarefa 3).
5. Perder o segredo não tem recuperação: é preciso cadastrar o destino de novo. Aceito por enquanto, e documentado no README (tarefa 4).

**Ainda não coberto:** URLs que levam à rede interna e o segredo legível no banco ficam para a fase 5, como previsto no desenho.

## Pronto quando

- `npm run app:create` devolve uma chave, e com ela é possível cadastrar, listar, ver e editar destinos.
- Sem a chave, só `/health` e `/docs` respondem.
- O CI passa no PR.
