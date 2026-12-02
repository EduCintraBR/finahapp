# Monitoria e alertas (Uptime Kuma + Telegram)

Quem avisa quando algo quebra: um **Uptime Kuma no servidor de dev** (fora da VPS de produção) consulta o app e
manda alerta num **chat de operação no Telegram**, com um **bot separado** do bot do app. A monitoria é por _pull_:
o Kuma pergunta, a produção não precisa enviar nada nem entrar na tailnet.

## O que gera os sinais

| Sinal                      | Quem grava                                                                           | Onde                                                        | Quem lê                                         |
| -------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------- |
| Heartbeat do worker        | `worker` (no boot e a cada 5 min; o watchdog encerra o processo se passar de 15 min) | `/ops-status/worker/worker-heartbeat` (volume `ops_status`) | healthcheck do `worker` e `GET /api/health/ops` |
| Resultado do último backup | `backup.sh` (no fim de cada execução, de forma atômica)                              | `/ops-status/backup/backup-status.json`                     | `GET /api/health/ops`                           |
| App e banco no ar          | `GET /api/health`                                                                    | —                                                           | Kuma, deploy, smoke                             |

`backup-status.json`: `{"status":"ok"|"error","timestamp":<epoch>,"offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}`.
`ok` só depois do off-site quando `RCLONE_REMOTE` está definido; qualquer falha grava `error` (inclusive
`RCLONE_REMOTE` sem `BACKUP_AGE_RECIPIENT`).

O volume `ops_status` tem uma subpasta por escritor: `/ops-status/worker` (dono `finah`, uid 1001, só o `worker`
grava) e `/ops-status/backup` (dono `root`, só o `backup` grava); a raiz é do `root`. O `app` monta tudo **só
leitura**. O worker não consegue plantar arquivos onde o backup (root) escreve, e o `backup.sh` grava o status com
`mktemp` + `mv` dentro da própria pasta. O container `backup` usa `umask 077` (dumps e `/etc/backup.env` em 0600). `GET /api/health/ops` exige o
token `OPS_HEALTH_TOKEN` (no `.env`, `Authorization: Bearer`, comparação em tempo constante) e devolve só idades e
estados, nenhum dado financeiro.

Limites que valem saber:

- O Docker Compose **não reinicia** container `unhealthy`. Quem reinicia o worker travado é o watchdog dele (sai com
  erro e o `restart: unless-stopped` sobe de novo). O healthcheck serve ao deploy e ao smoke.
- Se o event loop do worker travar, nem o watchdog roda: o heartbeat envelhece e o Kuma avisa pelo `/api/health/ops`.

## 1. Bot e chat de operação no Telegram

1. No Telegram, fale com o **@BotFather** → `/newbot` → um nome como "Finah Ops". Guarde o token (só no Kuma, nunca
   no repositório nem no `.env` do app). **Não use o bot do app.**
2. Crie um grupo "Finah Ops", adicione o bot novo e mande uma mensagem qualquer no grupo.
3. O Kuma descobre o chat id sozinho no passo 3 (botão "Auto Get"), ou abra
   `https://api.telegram.org/bot<token>/getUpdates` e copie o `chat.id` (negativo, para grupos).

## 2. Subir o Kuma no servidor de dev

No servidor de dev, a partir do checkout em `/opt/finah-dev`, **com a stack da dev no ar** (ela cria a rede
`finah-dev_monitor`, que o Kuma compartilha só com o `app`):

```bash
docker compose -f docker/uptime-kuma/docker-compose.yml up -d
tailscale serve --bg --https=8443 http://127.0.0.1:3002
```

O Kuma roda numa rede Docker própria, sem `network_mode: host`, com `cap_drop: [ALL]` e `no-new-privileges`: ele não
alcança o `127.0.0.1` do servidor (OpenBot, Postgres da dev). Da dev, ele só enxerga o `app` (`http://app:3000`); a
produção ele consulta pela internet. O painel fica em `127.0.0.1:3002` e chega à tailnet pelo `tailscale serve`.

Abra `https://<nome-do-servidor>.<sua-tailnet>.ts.net:8443` (só pela tailnet), crie o usuário admin com senha forte e ligue o 2FA
em Settings → Security.

## 3. Notificação

Settings → **Notifications** → Setup Notification → **Telegram**: token do bot de operação, chat id do grupo, marque
**Default enabled** e **Apply on all existing monitors**. Teste com "Test".

## 4. Monitores

| Monitor                   | Tipo                         | Alvo                                                       | Intervalo          | Regra                                   |
| ------------------------- | ---------------------------- | ---------------------------------------------------------- | ------------------ | --------------------------------------- |
| Produção: app             | HTTP(s) - Keyword            | `https://finahapp.com/api/health`                          | 60 s, 3 tentativas | palavra `"ok":true`                     |
| Dev: app                  | HTTP(s) - Keyword            | `http://app:3000/api/health`                               | 120 s              | palavra `"ok":true`                     |
| Dev: worker e backup      | HTTP(s) - Json Query         | `http://app:3000/api/health/ops` + cabeçalho do token      | 300 s              | HTTP 200 e `ok = true`; ver abaixo      |
| Produção: worker e backup | HTTP(s) - Json Query         | `https://finahapp.com/api/health/ops` + cabeçalho do token | 300 s              | igual; **só depois do merge na `main`** |
| Produção: certificado     | (no monitor "Produção: app") | —                                                          | —                  | ligue "Certificate Expiry Notification" |

Para os monitores `/api/health/ops`, em **Headers**: `{"Authorization": "Bearer <OPS_HEALTH_TOKEN>"}` (cada ambiente
com o seu token, gerado com `openssl rand -hex 32` e posto no `.env` daquele ambiente).

O endpoint responde:

| Situação                                       | HTTP | Corpo                              |
| ---------------------------------------------- | ---- | ---------------------------------- |
| Tudo em dia                                    | 200  | payload completo com `"ok": true`  |
| Worker ou backup vencido/com erro              | 503  | payload completo com `"ok": false` |
| Token errado ou ausente no pedido              | 401  | `{"ok": false}`                    |
| `OPS_HEALTH_TOKEN` não configurado no servidor | 503  | `{"ok": false}`                    |

Payload: `{ ok, worker: { ok, status, ageSeconds, maxAgeSeconds }, backup: { ok, status, offsite, ageSeconds,
lastOkAgeSeconds, maxAgeSeconds } }`. `worker.status` é `ok`, `stale` ou `missing`; `backup.status` é `ok`, `stale`,
`error`, `offsite_error`, `missing` ou `invalid`. Os limites padrão são 900 s para o worker e 93600 s (26 h; o backup
roda todo dia às 03:00) para o backup, ajustáveis por `OPS_WORKER_MAX_AGE_SECONDS` e `OPS_BACKUP_MAX_AGE_SECONDS`.

Como o 503 já marca o monitor como fora, a **Json Query** só confirma o corpo: expressão `ok`, valor esperado `true`.
Para uma regra explícita, use
`ok = true and worker.ageSeconds <= 900 and backup.ageSeconds <= 93600 and backup.status = "ok"`, com valor esperado
`true`. Na dev o off-site fica `skipped` (sem Drive), o que conta como ok.

## 5. Quem vigia o Kuma (dead-man externo)

Se o servidor de dev cair, o Kuma cai junto e ninguém avisa. Duas saídas:

- **Recomendado (grátis):** um check no [Healthchecks.io](https://healthchecks.io) (período 5 min, tolerância 10 min)
  com alerta por e-mail ou Telegram, e no servidor de dev um cron que só pinga se o Kuma responder. O endereço do
  check (com o UUID) fica num arquivo do `curl` com permissão 600, nunca na linha de comando (lá ele apareceria no
  `ps` de qualquer usuário do servidor):

  ```bash
  # como o usuário deploy: sudo -u deploy -i
  install -d -m 700 ~/.config
  printf 'url = "https://hc-ping.com/%s"\n' '<uuid-do-check>' > ~/.config/hc-curl.conf
  chmod 600 ~/.config/hc-curl.conf

  # crontab -e
  */5 * * * * curl -fsS -m 10 -o /dev/null http://127.0.0.1:3002/ && curl -fsS -m 10 --retry 3 -o /dev/null -K "$HOME/.config/hc-curl.conf"
  ```

- **Ou aceitar o risco**: enquanto o servidor de dev estiver fora do ar, a produção fica sem monitoria.

## Segredos e onde ficam

| Item                                 | Onde fica                                               | Nunca em                   |
| ------------------------------------ | ------------------------------------------------------- | -------------------------- |
| Token do bot de operação             | Kuma (Settings → Notifications)                         | repositório, `.env` do app |
| `OPS_HEALTH_TOKEN` (um por ambiente) | `.env` da VPS e do servidor de dev + cabeçalho no Kuma  | repositório                |
| UUID do Healthchecks.io              | `~deploy/.config/hc-curl.conf` (600) no servidor de dev | repositório                |
