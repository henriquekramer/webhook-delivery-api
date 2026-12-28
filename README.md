# Webhook Delivery API

Serviço que recebe eventos de um sistema e os entrega por HTTP às URLs cadastradas, com novas tentativas quando o destino falha e histórico de cada entrega.

Uma loja, por exemplo, envia `order.paid` uma vez. O serviço avisa o estoque, a nota fiscal e a transportadora, e insiste com quem estiver fora do ar.

> **Em construção.** A base está pronta: banco, validação, erros e documentação. Ainda não há rotas para cadastrar destinos nem enviar eventos. O que vem a seguir está nas [fases do desenho](docs/DESIGN.md#fases).

## Stack

Node 24 (TypeScript sem build) · Fastify 5 · Zod · Prisma 7 · PostgreSQL 18 · Vitest + Testcontainers · GitHub Actions

## Como rodar

Precisa de Node 24 e Docker.

```sh
nvm use
npm install
cp .env.example .env
docker compose up -d --wait
npm run db:deploy
npm run dev
```

A API responde em `http://127.0.0.1:3000/health`, e a documentação das rotas abre em `http://127.0.0.1:3000/docs`.

Para parar o banco, `docker compose down`. Os dados continuam guardados; `docker compose down -v` os apaga.

## Variáveis de ambiente

| Variável       | O que é                               | Padrão        |
| -------------- | ------------------------------------- | ------------- |
| `DATABASE_URL` | Endereço do PostgreSQL                | obrigatória   |
| `NODE_ENV`     | `development`, `test` ou `production` | `development` |
| `HOST`         | Endereço em que a API escuta          | `127.0.0.1`   |
| `PORT`         | Porta da API                          | `3000`        |

Com um valor inválido, ou com o banco fora do ar, a API não sobe e mostra o motivo. Em container, `HOST` precisa ser `0.0.0.0`.

## Banco de dados

As tabelas ficam em `prisma/schema.prisma`. Depois de alterá-lo:

```sh
npm run db:migrate -- --name o-que-mudou   # cria a migration e a aplica
npm run db:generate                        # atualiza o cliente tipado
```

## Testes

```sh
npm test
```

O Docker precisa estar aberto: cada execução cria um PostgreSQL temporário e o apaga no fim. O banco de desenvolvimento não é usado.

## Erros

Toda resposta de erro tem o mesmo formato. `details` aparece quando há campos inválidos:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Dados inválidos.",
    "details": [{ "path": "email", "message": "Invalid email address" }]
  }
}
```

## Scripts

| Comando                | O que faz                                 |
| ---------------------- | ----------------------------------------- |
| `npm run dev`          | Sobe a API e reinicia a cada mudança      |
| `npm start`            | Sobe a API sem reiniciar nem ler o `.env` |
| `npm test`             | Roda os testes                            |
| `npm run typecheck`    | Confere os tipos                          |
| `npm run lint`         | Procura problemas no código               |
| `npm run format`       | Formata os arquivos                       |
| `npm run format:check` | Confere a formatação                      |
| `npm run db:deploy`    | Aplica as migrations que faltam           |
| `npm run db:migrate`   | Cria e aplica uma migration               |
| `npm run db:generate`  | Gera o cliente do Prisma                  |
| `npm run db:studio`    | Abre o banco no navegador                 |

## Documentação

- [Desenho](docs/DESIGN.md): domínio, regras, decisões e fases.
- [Specs](docs/specs/): o plano de cada fase.
