# CLAUDE.md

Serviço de entrega de webhooks com Fastify, Prisma, PostgreSQL e BullMQ. Leia [docs/DESIGN.md](docs/DESIGN.md) para domínio, regras e fases. O plano de cada fase fica em `docs/specs/`.

## Convenções

- Node 24 roda `.ts` direto, **sem build**: imports relativos terminam em `.ts`, tipos com `import type`, nada de `enum` ou `namespace`.
- Código e rotas em inglês; mensagens de erro e documentação em português.
- São dois programas: `src/server.ts` (API) e `src/worker.ts` (envia as entregas). O início comum fica em `src/startup.ts`.
- `buildApp()` monta a API sem abrir porta. Cada teste cria a própria instância e usa `app.inject()`.
- `process.env` só é lido em `src/startup.ts`, que o entrega ao `loadEnv`, em `prisma.config.ts` e em `scripts/`. Nova variável: atualizar `.env.example`.
- Rotas em plugins `FastifyPluginAsyncZod`, um `routes.ts` por pasta, registrados no `buildApp` depois do `registerDocs`. Toda rota declara o schema da entrada e o da resposta: campo não declarado na resposta não é enviado.
- Rotas protegidas entram no escopo do `requireApiKey`, em `src/app.ts`. Rota aberta fica fora dele e declara `security: []`. Quem chama está em `request.application`.
- Toda consulta de rota protegida filtra por `applicationId`, inclusive na atualização. Recurso de outra aplicação responde o mesmo 404 de um que não existe.
- Segredo e API key aparecem só na criação. Consultas usam `select` sem o segredo, e erro vai para o log pelo `toLoggableError`.
- O segredo do destino só vai para o banco pelo `encryptSecret`, e só o `deliver` o decifra.
- Requisição para uma URL informada por quem usa a API sai só pelo `send`, que recusa endereços internos na consulta ao DNS. Nunca `fetch`. A opção `blockList` do Node não serve: o HTTPS a ignora.
- A fila só carrega ids de entrega, postos nela depois de gravar no banco. O PostgreSQL é a fonte da verdade; Redis fora do ar não pode derrubar a API.
- O banco decide quando será a próxima tentativa (`next_attempt_at`), nunca o job. As opções `attempts` e `backoff` do BullMQ não são usadas. Entrega `pending` fora da fila é recuperada pela varredura, em `src/deliveries/sweep.ts`.
- Quando dois pedidos podem disputar o mesmo registro, quem decide é o banco: `UPDATE` que exige o estado anterior ou índice único. Consultar antes não basta.
- Contadores de limite usam a conexão do `createRedis`, que falha na hora. Sem o Redis, o limite deixa de valer; nunca impede a requisição ou o envio.
- O log traz ids, status e código de erro. Nunca API key, segredo, conteúdo do evento ou URL do destino.
- Erro previsto: `throw new AppError(status, code, message)`. Qualquer outro vira 500 genérico na resposta e vai completo para o log.
- Prisma fixo na versão 7. Mudou o `schema.prisma`: `npm run db:migrate -- --name <nome>` e `npm run db:generate`. O `src/generated/` fica fora do Git.
- Testes em `tests/`, com o Docker aberto. Quem usa o banco importa `db` de `tests/db.ts`, que esvazia as tabelas antes de cada teste.
- TypeScript fixo em `~6.0`, a versão já usada com o typescript-eslint.
- Documentação do Fastify para consulta: https://fastify.dev/llms.txt

## Antes de concluir uma tarefa

```sh
npm run typecheck && npm run lint && npm run format:check && npm test
```

## Fluxo

Uma fase por branch (`feat/…`, `chore/…`), PR para `main`. Plano da fase, aprovação, testes, implementação.
