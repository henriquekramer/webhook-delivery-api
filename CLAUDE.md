# CLAUDE.md

Serviço de entrega de webhooks com Fastify, Prisma, PostgreSQL e BullMQ. Leia [docs/DESIGN.md](docs/DESIGN.md) para domínio, regras e fases. O plano de cada fase fica em `docs/specs/`.

## Convenções

- Node 24 roda `.ts` direto, **sem build**: imports relativos terminam em `.ts`, tipos com `import type`, nada de `enum` ou `namespace`.
- Código e rotas em inglês; mensagens de erro e documentação em português.
- `buildApp()` monta a API sem abrir porta. Cada teste cria a própria instância e usa `app.inject()`.
- `process.env` só é lido em `src/server.ts`, que o entrega ao `loadEnv`. Nova variável: atualizar `.env.example`.
- TypeScript fixo em `~6.0`, a versão já usada com o typescript-eslint.
- Documentação do Fastify para consulta: https://fastify.dev/llms.txt

## Antes de concluir uma tarefa

```sh
npm run typecheck && npm run lint && npm run format:check && npm test
```

## Fluxo

Uma fase por branch (`feat/…`, `chore/…`), PR para `main`. Plano da fase, aprovação, testes, implementação.
