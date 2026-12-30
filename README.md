# Webhook Delivery API

Serviço que recebe eventos de um sistema e os entrega por HTTP às URLs cadastradas, com novas tentativas quando o destino falha e histórico de cada entrega.

Uma loja, por exemplo, envia `order.paid` uma vez. O serviço avisa o estoque, a nota fiscal e a transportadora, e insiste com quem estiver fora do ar.

> **Em construção.** Faltam a observabilidade e a publicação na AWS, as próximas [fases do desenho](docs/DESIGN.md#fases).

## Stack

Node 24 (TypeScript sem build) · Fastify 5 · Zod · Prisma 7 · PostgreSQL 18 · Redis 8 · BullMQ · Vitest + Testcontainers · GitHub Actions

## Como rodar

Precisa de Node 24 e Docker.

```sh
nvm use
npm install
cp .env.example .env
openssl rand -base64 32
```

O último comando gera uma chave. Cole-a no `.env`, em `SECRETS_KEY=`: é com ela que os segredos dos destinos são cifrados. Depois:

```sh
docker compose up -d --wait
npm run db:deploy
npm run dev
```

Em outro terminal, suba o worker, o programa que envia as entregas:

```sh
npm run dev:worker
```

A API responde em `http://127.0.0.1:3000/health`, e a documentação das rotas abre em `http://127.0.0.1:3000/docs`.

Para parar o PostgreSQL e o Redis, `docker compose down`. Os dados do PostgreSQL continuam guardados; `docker compose down -v` os apaga.

## Primeira entrega

O caminho completo, do cadastro até ver o evento chegar. Deixe a API e o worker rodando e use um terceiro terminal.

**1. Crie uma aplicação.** Cada sistema que usa o serviço é uma aplicação, identificada por uma API key:

```sh
npm run app:create -- "Loja do João"
```

A chave aparece só desta vez. Guarde-a em uma variável do terminal:

```sh
API_KEY=whk_...
```

**2. Cadastre um destino**, a URL que vai receber os eventos. Esta é a do destino de teste do passo 3:

```sh
curl http://127.0.0.1:3000/endpoints \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "url": "http://127.0.0.1:4000", "eventTypes": ["order.paid"] }'
```

A resposta traz o `secret`, que o destino usa para conferir a assinatura. Ele também aparece só desta vez: se for perdido, cadastre o destino de novo e desative o antigo.

**3. Suba o destino de teste** em outro terminal, com esse `secret`:

```sh
npm run receiver -- whsec_...
```

**4. Envie um evento**, no terminal em que está a `API_KEY`:

```sh
curl http://127.0.0.1:3000/events \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "type": "order.paid", "data": { "orderId": 42 } }'
```

O evento aparece no terminal do destino, com a assinatura conferida. A API responde antes disso, com a entrega ainda `pending`. Para ver o resultado, use o `id` do evento:

```sh
curl http://127.0.0.1:3000/events/ID_DO_EVENTO \
  -H "Authorization: Bearer $API_KEY"
```

Se você cadastrar o mesmo destino duas vezes, ele recebe dois avisos e recusa com 401 o que foi assinado com o segredo antigo. Desative o cadastro que sobrou:

```sh
curl -X PATCH http://127.0.0.1:3000/endpoints/ID_DO_DESTINO \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "active": false }'
```

As outras rotas estão em `/docs`. Use o botão **Authorize** para informar a chave.

## Quando o destino falha

O serviço tenta de novo sozinho, até cinco vezes:

| Tentativa | Espera antes dela |
| --------- | ----------------- |
| 1         | nenhuma           |
| 2         | 1 min             |
| 3         | 5 min             |
| 4         | 30 min            |
| 5         | 2 h               |

Para ver isso acontecer, pare o destino de teste com `Ctrl+C`, envie outro evento e liste as entregas que ainda não chegaram:

```sh
curl "http://127.0.0.1:3000/deliveries?status=pending" \
  -H "Authorization: Bearer $API_KEY"
```

O `nextAttemptAt` mostra quando será a próxima tentativa. Suba o destino de novo, com o mesmo comando do passo 3: o evento chega em cerca de 1 minuto. Depois, use o `id` da entrega para ver cada tentativa, com a resposta ou o erro:

```sh
curl http://127.0.0.1:3000/deliveries/ID_DA_ENTREGA \
  -H "Authorization: Bearer $API_KEY"
```

Para testar outras respostas do destino, use `npm run receiver -- whsec_... --status 500`.

Depois da quinta falha, a entrega vira `failed`, e o serviço desiste. Com o destino corrigido, reenvie. São mais cinco tentativas, e o histórico continua:

```sh
curl -X POST http://127.0.0.1:3000/deliveries/ID_DA_ENTREGA/retry \
  -H "Authorization: Bearer $API_KEY"
```

## Enviar sem medo de repetir

Se a conexão cair antes da resposta, quem enviou não sabe se o evento foi aceito. Com uma `Idempotency-Key`, pode enviar de novo sem gerar outro aviso:

```sh
curl http://127.0.0.1:3000/events \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: pedido-42-pago" \
  -d '{ "type": "order.paid", "data": { "orderId": 42 } }'
```

A chave é um texto de até 255 caracteres, escolhido por quem envia. Repetir o comando devolve o evento original. A mesma chave com outro conteúdo responde 409.

## O que o destino recebe

Um `POST` no padrão [Standard Webhooks](https://www.standardwebhooks.com), com este corpo:

```json
{ "type": "order.paid", "timestamp": "2026-12-28T22:15:03.120Z", "data": { "orderId": 42 } }
```

| Cabeçalho           | O que é                                                          |
| ------------------- | ---------------------------------------------------------------- |
| `webhook-id`        | Id do evento. Serve para reconhecer um aviso que chegou repetido |
| `webhook-timestamp` | Hora do envio, em segundos                                       |
| `webhook-signature` | Assinatura do id, da hora e do corpo                             |

Quem recebe deve conferir a assinatura com uma das bibliotecas do padrão, como em [`scripts/receiver.ts`](scripts/receiver.ts), e responder 2xx em até 10 segundos. Qualquer outra resposta conta como falha, inclusive 4xx, e o aviso é enviado de novo mais tarde. Um aviso também pode chegar repetido; nesse caso, o `webhook-id` é o mesmo.

## Proteções

- **Endereços internos:** um destino não pode apontar para esta máquina nem para a rede interna. O cadastro responde 400. Se for um domínio que leva a um desses endereços, o envio é bloqueado, e o histórico mostra `BLOCKED_ADDRESS`. Em desenvolvimento, `ALLOW_PRIVATE_ENDPOINTS=true` libera, para o destino de teste funcionar.
- **Segredos cifrados:** o banco guarda o segredo de cada destino com AES-256-GCM, e a chave fica em `SECRETS_KEY`. Guarde-a fora do banco: se ela for perdida ou trocada, os destinos precisam ser cadastrados de novo. Para um banco criado antes da cifra, rode `npm run secrets:encrypt` uma vez.
- **Requisições:** cada aplicação pode fazer até 600 por minuto. Acima disso, a API responde 429 `RATE_LIMITED`, e o cabeçalho `Retry-After` diz quantos segundos esperar.
- **Envios:** cada destino recebe até 10 avisos por segundo. Os outros esperam a vez, sem gastar tentativa e sem atrasar os demais destinos.

Os dois limites são contadores no Redis, somados entre todas as cópias da API e do worker. Se ele não responder, o serviço segue sem limite.

## Variáveis de ambiente

| Variável                  | O que é                                                        | Padrão        |
| ------------------------- | -------------------------------------------------------------- | ------------- |
| `DATABASE_URL`            | Endereço do PostgreSQL                                         | obrigatória   |
| `REDIS_URL`               | Endereço do Redis                                              | obrigatória   |
| `SECRETS_KEY`             | Cifra os segredos dos destinos: 32 bytes em base64             | obrigatória   |
| `ALLOW_PRIVATE_ENDPOINTS` | `true` permite destinos na rede interna. Só em desenvolvimento | `false`       |
| `NODE_ENV`                | `development`, `test` ou `production`                          | `development` |
| `HOST`                    | Endereço em que a API escuta                                   | `127.0.0.1`   |
| `PORT`                    | Porta da API                                                   | `3000`        |

Com um valor inválido, ou com o PostgreSQL fora do ar, a API e o worker não sobem e mostram o motivo. Sem o Redis, a API continua aceitando eventos, e as entregas saem quando ele volta, mesmo que volte vazio. Em container, `HOST` precisa ser `0.0.0.0`.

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

O Docker precisa estar aberto: cada execução cria um PostgreSQL e um Redis temporários e os apaga no fim. Os de desenvolvimento não são usados.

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

| Comando                   | O que faz                                    |
| ------------------------- | -------------------------------------------- |
| `npm run dev`             | Sobe a API e reinicia a cada mudança         |
| `npm run dev:worker`      | Sobe o worker e reinicia a cada mudança      |
| `npm start`               | Sobe a API sem reiniciar nem ler o `.env`    |
| `npm run start:worker`    | Sobe o worker sem reiniciar nem ler o `.env` |
| `npm run app:create`      | Cria uma aplicação e mostra a API key        |
| `npm run receiver`        | Sobe um destino de teste                     |
| `npm run secrets:encrypt` | Cifra os segredos gravados antes da cifra    |
| `npm test`                | Roda os testes                               |
| `npm run typecheck`       | Confere os tipos                             |
| `npm run lint`            | Procura problemas no código                  |
| `npm run format`          | Formata os arquivos                          |
| `npm run format:check`    | Confere a formatação                         |
| `npm run db:deploy`       | Aplica as migrations que faltam              |
| `npm run db:migrate`      | Cria e aplica uma migration                  |
| `npm run db:generate`     | Gera o cliente do Prisma                     |
| `npm run db:studio`       | Abre o banco no navegador                    |

## Documentação

- [Desenho](docs/DESIGN.md): domínio, regras, decisões e fases.
- [Specs](docs/specs/): o plano de cada fase.
