# Webhook Delivery API

Serviço que recebe eventos de um sistema e os entrega por HTTP às URLs cadastradas, com novas tentativas quando o destino falha e histórico de cada entrega.

Uma loja, por exemplo, envia `order.paid` uma vez. O serviço avisa o estoque, a nota fiscal e a transportadora, e insiste com quem estiver fora do ar.

> **Em construção.** Por enquanto, a API só responde `GET /health` e ainda não se conecta ao banco. O que vem a seguir está nas [fases do desenho](docs/DESIGN.md#fases).

## Stack

Node 24 (TypeScript sem build) · Fastify 5 · Zod · PostgreSQL 18 · Vitest

## Como rodar

Precisa de Node 24 e Docker.

```sh
nvm use
npm install
cp .env.example .env
docker compose up -d --wait
npm run dev
```

A API responde em `http://127.0.0.1:3000/health`.

Para parar o banco, `docker compose down`. Os dados continuam guardados; `docker compose down -v` os apaga.

## Variáveis de ambiente

| Variável   | O que é                               | Padrão        |
| ---------- | ------------------------------------- | ------------- |
| `NODE_ENV` | `development`, `test` ou `production` | `development` |
| `HOST`     | Endereço em que a API escuta          | `127.0.0.1`   |
| `PORT`     | Porta da API                          | `3000`        |

Com um valor inválido, a API não sobe e mostra qual variável corrigir. Em container, `HOST` precisa ser `0.0.0.0`.

## Scripts

| Comando                | O que faz                            |
| ---------------------- | ------------------------------------ |
| `npm run dev`          | Sobe a API e reinicia a cada mudança |
| `npm start`            | Sobe a API sem reiniciar             |
| `npm test`             | Roda os testes                       |
| `npm run typecheck`    | Confere os tipos                     |
| `npm run lint`         | Procura problemas no código          |
| `npm run format`       | Formata os arquivos                  |
| `npm run format:check` | Confere a formatação                 |

## Documentação

- [Desenho](docs/DESIGN.md): domínio, regras, decisões e fases.
- [Specs](docs/specs/): o plano de cada fase.
