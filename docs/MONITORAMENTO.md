# Monitoria e alertas (Uptime Kuma + Telegram)

Quem avisa quando algo quebra: um **Uptime Kuma no servidor de dev** (fora da VPS de produção) consulta o app e
manda alerta num **chat de operação no Telegram**, com um **bot separado** do bot do app. A monitoria é por _pull_:
o Kuma pergunta, a produção não precisa enviar nada nem entrar na tailnet.

## O que gera os sinais

| Sinal                      | Quem grava                                                                           | Onde                                                 | Quem lê                                         |
| -------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------- |
| Heartbeat do worker        | `worker` (no boot e a cada 5 min; o watchdog encerra o processo se passar de 15 min) | `/ops-status/worker-heartbeat` (volume `ops_status`) | healthcheck do `worker` e `GET /api/health/ops` |
| Resultado do último backup | `backup.sh` (no fim de cada execução, de forma atômica)                              | `/ops-status/backup-status.json`                     | `GET /api/health/ops`                           |
| App e banco no ar          | `GET /api/health`                                                                    | —                                                    | Kuma, deploy, smoke                             |

`backup-status.json`: `{"status":"ok"|"error","timestamp":<epoch>,"offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}`.
`ok` só depois do off-site quando `RCLONE_REMOTE` está definido; qualquer falha grava `error` (inclusive
`RCLONE_REMOTE` sem `BACKUP_AGE_RECIPIENT`).

O volume `ops_status` é gravável no `worker` e no `backup` e **só leitura** no `app`. `GET /api/health/ops` exige o
token `OPS_HEALTH_TOKEN` (no `.env`) e devolve só idades e estados, nenhum dado financeiro.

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

No servidor de dev, a partir do checkout em `/opt/finah-dev`:

```bash
docker compose -f docker/uptime-kuma/docker-compose.yml up -d
tailscale serve --bg --https=8443 http://127.0.0.1:3002
```

Abra `https://finah-dev.taile04221.ts.net:8443` (só pela tailnet), crie o usuário admin com senha forte e ligue o 2FA
em Settings → Security.

## 3. Notificação

Settings → **Notifications** → Setup Notification → **Telegram**: token do bot de operação, chat id do grupo, marque
**Default enabled** e **Apply on all existing monitors**. Teste com "Test".

## 4. Monitores

| Monitor                   | Tipo                         | Alvo                                                        | Intervalo          | Regra                                      |
| ------------------------- | ---------------------------- | ----------------------------------------------------------- | ------------------ | ------------------------------------------ |
| Produção: app             | HTTP(s) - Keyword            | `https://finahapp.com/api/health`                           | 60 s, 3 tentativas | palavra `"ok":true`                        |
| Dev: app                  | HTTP(s) - Keyword            | `http://127.0.0.1:3001/api/health`                          | 120 s              | palavra `"ok":true`                        |
| Dev: worker e backup      | HTTP(s) - Json Query         | `http://127.0.0.1:3001/api/health/ops` + cabeçalho do token | 300 s              | heartbeat < 15 min e backup ok; ver abaixo |
| Produção: worker e backup | HTTP(s) - Json Query         | `https://finahapp.com/api/health/ops` + cabeçalho do token  | 300 s              | igual; **só depois do merge na `main`**    |
| Produção: certificado     | (no monitor "Produção: app") | —                                                           | —                  | ligue "Certificate Expiry Notification"    |

Para os monitores `/api/health/ops`: em **Headers**, o cabeçalho do token no formato definido pelo PR do backend
(ex.: `{"Authorization": "Bearer <OPS_HEALTH_TOKEN>"}`, cada ambiente com o seu token). A regra fica na **Json Query**
conforme os campos finais do endpoint. Exemplo, se ele devolver `worker.heartbeatAgeSeconds` e `backup.lastOkAgeSeconds`:
`worker.heartbeatAgeSeconds < 900 and backup.lastOkAgeSeconds < 93600 and backup.status = "ok"`, com valor esperado
`true`. 93600 s = 26 h: o backup roda todo dia às 03:00. Na dev o off-site fica `skipped` (sem Drive).

## 5. Quem vigia o Kuma (dead-man externo)

Se o servidor de dev cair, o Kuma cai junto e ninguém avisa. Duas saídas:

- **Recomendado (grátis):** um check no [Healthchecks.io](https://healthchecks.io) (período 5 min, tolerância 10 min)
  com alerta por e-mail ou Telegram, e no servidor de dev um cron que só pinga se o Kuma responder:

  ```bash
  # crontab -e (usuário deploy)
  */5 * * * * curl -fsS -m 10 -o /dev/null http://127.0.0.1:3002/ && curl -fsS -m 10 --retry 3 -o /dev/null https://hc-ping.com/<uuid-do-check>
  ```

- **Ou aceitar o risco**: enquanto o servidor de dev estiver fora do ar, a produção fica sem monitoria.

## Segredos e onde ficam

| Item                                 | Onde fica                                              | Nunca em                   |
| ------------------------------------ | ------------------------------------------------------ | -------------------------- |
| Token do bot de operação             | Kuma (Settings → Notifications)                        | repositório, `.env` do app |
| `OPS_HEALTH_TOKEN` (um por ambiente) | `.env` da VPS e do servidor de dev + cabeçalho no Kuma | repositório                |
| UUID do Healthchecks.io              | crontab do servidor de dev                             | repositório                |
