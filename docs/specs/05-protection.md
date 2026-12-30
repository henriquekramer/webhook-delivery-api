# Fase 5 — Proteção

**Objetivo:** ninguém usa o serviço para alcançar a rede interna, um vazamento do banco não entrega os segredos, e nem uma aplicação nem um destino são sobrecarregados.

**Desenho:** [docs/DESIGN.md](../DESIGN.md), "Proteção (fase 5)". **Branch:** `feat/protection`.

**Abordagem:** cada proteção fica no ponto em que o risco acontece. O IP é conferido na hora da conexão, o segredo é cifrado antes de ir para o banco, e os dois limites são contadores no Redis.

**Alternativas descartadas:**

- Conferir o IP só no cadastro: quem controla o DNS cadastra um endereço público e depois o aponta para a rede interna.
- Limite de envios do BullMQ: a versão gratuita limita a fila inteira, então um destino lento atrasaria os outros.

**Fica para depois:** troca da chave de cifra, limite para quem não tem API key (fase 7, na borda da AWS), índice do filtro por destino e desativação automática de um destino que só falha.

## Regras gerais

- As das fases anteriores. Uma dependência nova: `@fastify/rate-limit`.
- Variáveis novas: `SECRETS_KEY`, obrigatória, e `ALLOW_PRIVATE_ENDPOINTS`, com padrão `false`.
- Com o Redis fora do ar, os limites deixam de valer, e nada para por causa deles.

## Arquivos

```
src/env.ts                       + SECRETS_KEY e ALLOW_PRIVATE_ENDPOINTS
src/redis.ts                     conexão dos contadores, que falha na hora se o Redis cair
src/endpoints/private-address.ts faixas de IP recusadas
src/endpoints/secret.ts          + cifra e decifra
src/endpoints/routes.ts          recusa endereço interno; grava o segredo cifrado
src/deliveries/send.ts           confere o IP na conexão
src/deliveries/rate-limit.ts     limite por destino
src/deliveries/deliver.ts        decifra o segredo; adia quando o destino está no limite
src/auth/limit-requests.ts       limite por aplicação
scripts/encrypt-secrets.ts       cifra os segredos que já existem
```

---

## Tarefa 1: endereços internos

**O risco (SSRF):** a URL do destino é escolhida por quem usa a API, mas quem faz a requisição é o nosso worker, que está dentro da nossa rede. Um destino `http://169.254.169.254` leria as credenciais do servidor na AWS.

**Produz:** `isPrivateAddress(ip): boolean`; `isPrivateUrl(url): boolean`; `send(request, { timeoutMs, allowPrivate })`.

- O `send` troca o `fetch` pelo `request` de `node:http` e `node:https`, que aceita uma consulta ao DNS própria (`lookup`). Ela recusa o endereço interno, e a conexão usa o mesmo IP que foi conferido. Com um IP na URL não há consulta, então ele é conferido antes. O `fetch` só permitiria isso com mais uma dependência.
- A opção `blockList` do Node foi descartada: ela funciona com HTTP, mas o HTTPS a ignora (Node 24.23).
- Recusados nos testes, em HTTP e HTTPS: `127.0.0.1`, `localhost`, `[::ffff:127.0.0.1]` e um domínio público que aponta para `127.0.0.1`. Formas como `2130706433` e `0x7f.1` viram `127.0.0.1` ao ler a URL.
- Faixas recusadas: esta máquina, redes privadas, link-local, CGNAT, multicast e reservadas, em IPv4 e IPv6, inclusive IPv4 embutido em IPv6.
- No envio, o bloqueio vira `BLOCKED_ADDRESS` no histórico e segue as tentativas normais: pode ser um erro de DNS já corrigido.
- No cadastro e na edição, um IP interno ou `localhost` responde 400 no campo `url`, para avisar cedo. O DNS não é consultado ali; quem garante é o envio.
- `ALLOW_PRIVATE_ENDPOINTS=true` libera os endereços internos. Fica no `.env.example`, para o destino de teste funcionar em desenvolvimento.
- O resto do `send` não muda: não segue redirecionamento, espera até 10 segundos e registra só o código do erro.

- [x] Testes em `tests/private-address.test.ts` e `tests/send.test.ts`: cada faixa, no primeiro e no último endereço; os vizinhos públicos passam; um nome que resolve para `127.0.0.1` é recusado e o destino não recebe nada; com a permissão, recebe. Os testes atuais do `send` continuam valendo.
- [x] Em `tests/endpoints.test.ts`: `POST` e `PATCH` com endereço interno respondem 400.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: recusa de endereços internos`.

## Tarefa 2: segredos cifrados

**O risco:** quem lê uma cópia do banco consegue assinar avisos falsos em nome da loja.

**Produz:** `encryptSecret(secret, key): string` e `decryptSecret(stored, key): string`.

- AES-256-GCM, do `node:crypto`. Um hash não serve: o worker precisa do segredo original para assinar. O GCM também acusa se o valor foi alterado.
- `SECRETS_KEY`: 32 bytes em base64, gerados com `openssl rand -base64 32`. Fora do banco, para que o vazamento de um não baste.
- Formato gravado: `v1.<iv>.<tag>.<texto cifrado>`. O `iv` é aleatório a cada segredo. O `v1` permite trocar o método depois.
- `npm run secrets:encrypt` cifra os segredos que já existem. Pode rodar mais de uma vez: ignora os já cifrados.
- Chave errada é erro nosso, não do destino: não gasta tentativa e aparece no log, sem o segredo.

- [x] Testes em `tests/secret.test.ts`: ida e volta; o mesmo segredo gera textos diferentes; valor alterado ou outra chave lança erro. Em `tests/endpoints.test.ts`: o banco não guarda o segredo devolvido.
- [x] O destino continua conferindo a assinatura com o segredo da criação. O script cifra uma vez só. `loadEnv` recusa chave ausente ou de outro tamanho.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: segredos cifrados no banco`.

## Tarefa 3: limite por API key

**O risco:** uma aplicação com defeito, em laço, ocupa a API e deixa as outras lentas.

**Produz:** até 600 requisições por minuto por aplicação; acima disso, 429 `RATE_LIMITED`, com o cabeçalho `Retry-After`.

- `@fastify/rate-limit` no escopo das rotas protegidas, depois da conferência da chave, contando por `application.id`. O contador fica no Redis, para valer com mais de uma cópia da API.
- `/health` e `/docs` não contam.
- `skipOnError`: com o Redis fora do ar, a requisição passa. A conexão usa `enableOfflineQueue: false`, para falhar na hora em vez de esperar. Testado: resposta em 2 ms com o Redis parado. Se ele aceitar a conexão e não responder, a espera é de no máximo meio segundo (`commandTimeout`).
- Sem uma conexão com o Redis, o plugin conta na memória. Assim, esquecer de informá-la não desliga o limite.

- [x] Testes em `tests/rate-limit.test.ts`, com limite baixo: a seguinte ao limite responde 429 no formato de erro da API, com `Retry-After`; outra aplicação não é afetada; sem chave continua 401; com o Redis fora do ar ou travado, passa.
- [x] Rodar e ver falhar. Implementar.
- [x] Commit: `feat: limite de requisições por aplicação`.

## Tarefa 4: limite por destino

**O risco:** depois de uma queda, centenas de entregas acumuladas saem juntas e derrubam de novo o destino que acabou de voltar.

**Produz:** até 10 envios por segundo por destino; `createEndpointLimiter(redis, log)`, com `reserve(endpointId): Promise<Date | null>`, que devolve quando enviar, ou `null` se pode agora.

- Um contador por destino e por segundo. Quem passa do limite recebe um segundo mais à frente, conforme a posição: a 25ª entrega vai para dois segundos depois.
- O job é adiado como numa nova tentativa, mas **sem gastar tentativa** nem mudar `next_attempt_at`: nada foi enviado.
- Os outros destinos não esperam. Testado com 100 entregas para um destino e 5 para outro: 10 por segundo no primeiro, e as 5 do outro em 50 ms.
- Com o Redis fora do ar, envia sem limite.

- [ ] Testes em `tests/endpoint-limit.test.ts`: 25 entregas para o mesmo destino chegam todas, no máximo 10 em cada segundo; as de outro destino não esperam; o histórico mostra uma tentativa só.
- [ ] Rodar e ver falhar. Implementar.
- [ ] Verificar com os programas de verdade: 100 entregas acumuladas com o destino desligado.
- [ ] Commit: `feat: limite de envios por destino`.

## Tarefa 5: README e PR

- [ ] README: variáveis novas, como gerar a `SECRETS_KEY`, os dois limites e os endereços recusados. Sai o aviso de não publicar. Executar os comandos como estão escritos.
- [ ] `DESIGN.md`: regras da proteção e limitações. `CLAUDE.md`: requisição para URL de usuário só pelo `send`; segredo só cifrado.
- [ ] Commit: `docs: proteção`. Push, PR e CI verde.

---

## Pronto quando

1. Um destino que aponta para a rede interna, pelo IP ou pelo DNS, não recebe nada.
2. O banco não tem nenhum segredo legível, e os destinos continuam conferindo a assinatura.
3. A 601ª requisição de uma aplicação no mesmo minuto recebe 429, e as outras aplicações não percebem.
4. Cem entregas acumuladas para um destino saem a 10 por segundo, sem atrasar os outros.
5. Com o Redis fora do ar, a API continua aceitando eventos.
6. As quatro verificações passam, localmente e no CI.
