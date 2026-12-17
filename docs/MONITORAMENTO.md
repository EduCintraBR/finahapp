# Monitoria e alertas (Uptime Kuma + e-mail)

Quem avisa quando algo quebra: um **Uptime Kuma no servidor de dev** (fora da VPS de produção) consulta o app e
manda alerta por **e-mail transacional só de envio** (Resend ou Brevo). Um **dead-man no Healthchecks.io** avisa,
também por e-mail, se o próprio Kuma ou o servidor de dev pararem. A monitoria é por _pull_: o Kuma pergunta, a
produção não precisa enviar nada nem entrar na tailnet. O app e o worker não mandam e-mail nem guardam chave de envio.

## O que gera os sinais

| Sinal                                | Quem grava                                                                           | Onde                                                        | Quem lê                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------- |
| Heartbeat do worker                  | `worker` (no boot e a cada 5 min; o watchdog encerra o processo se passar de 15 min) | `/ops-status/worker/worker-heartbeat` (volume `ops_status`) | healthcheck do `worker` e `GET /api/health/ops` |
| Resultado do último backup           | `backup.sh` (no fim de cada execução, de forma atômica)                              | `/ops-status/backup/backup-status.json`                     | `GET /api/health/ops`                           |
| Última geração de fixos e benefícios | `worker` (no fim de cada geração, de forma atômica)                                  | `/ops-status/worker/worker-jobs.json`                       | `GET /api/health/ops`                           |
| Último ensaio de restauração         | `ensaio.sh` (todo dia 1 às 04:30; [GUIA](GUIA.md#ensaio-mensal-de-restauração))      | `/ops-status/backup/restore-drill.json`                     | `GET /api/health/ops`                           |
| Banco antigo de uma Família          | `banco-antigo.sh` (todo dia às 12:00; só lê, não apaga nada)                         | `/ops-status/backup/old-databases.json`                     | `GET /api/health/ops`                           |
| App e banco no ar                    | `GET /api/health`                                                                    | —                                                           | Kuma, deploy, smoke                             |

`worker-jobs.json`: `{"timestamp":<epoch>,"recurring":{"ok","created","failed"},"benefits":{"ok","created","failed"}}`,
só horário e contagens. Fixos e benefícios rodam de forma independente, e o erro de um item não impede os outros:
ele entra em `failed`. Se um gerador cair por inteiro, grava `ok: false` e `failed: 1` para ele.

`backup-status.json`: `{"status":"ok"|"error","timestamp":<epoch>,"offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}`.
`ok` só depois do off-site quando `RCLONE_REMOTE` está definido; qualquer falha grava `error` (inclusive
`RCLONE_REMOTE` sem `BACKUP_AGE_RECIPIENT`). Quando só o envio off-site falha, o deploy de produção avisa e segue, mas o
status continua `error`.

`restore-drill.json`: `{"status":"ok"|"error","timestamp":<epoch>}`, só resultado e horário.

`old-databases.json`: `{"timestamp":<epoch>,"status":"ok","count":<n>}` ou `{"timestamp":<epoch>,"status":"error"}`. `count` é
quantos bancos que saíram de uso na restauração de uma Família estão guardados há mais de 7 dias.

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

## 1. E-mail transacional só de envio (Resend ou Brevo)

Escolha **um** dos dois. Use uma **chave que só envia e-mail**, nunca a senha de uma caixa de e-mail pessoal (uma
senha de app daria leitura da caixa a quem comprometesse o Kuma).

1. Crie a conta no provedor e cadastre um **domínio de envio**, de preferência um subdomínio só para isso (ex.:
   `alertas.finahapp.com`), para não misturar com outros e-mails do domínio.
2. No DNS do `finahapp.com`, crie os registros que o provedor mostrar e espere ele marcar o domínio como verificado:
   - **SPF** (TXT, e no Resend também um MX do subdomínio de retorno);
   - **DKIM** (TXT ou CNAME);
   - **DMARC**, se ainda não existir: `_dmarc.finahapp.com` TXT `v=DMARC1; p=none; rua=mailto:<seu-e-mail>`.
     Depois de algumas semanas sem falhas nos relatórios, suba para `p=quarantine`.
3. Gere a credencial só de envio:
   - **Resend:** API key com permissão **Sending access**, restrita ao domínio de envio. No SMTP: servidor
     `smtp.resend.com`, porta `465` (SSL), usuário `resend`, senha = a API key.
   - **Brevo:** **SMTP key** (Settings → SMTP & API → SMTP). No SMTP: servidor `smtp-relay.brevo.com`, porta `587`
     (STARTTLS), usuário = o login SMTP que a tela mostra, senha = a SMTP key.
4. A credencial fica **só no Kuma** (passo 3). Não vai para o repositório nem para o `.env` do app.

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

Settings → **Notifications** → Setup Notification → **Email (SMTP)**:

- servidor, porta, segurança, usuário e senha do passo 1;
- **From**: um endereço do domínio verificado (ex.: `Finah Monitor <monitor@alertas.finahapp.com>`);
- **To**: os e-mails de quem recebe os alertas;
- marque **Default enabled** e **Apply on all existing monitors**.

Teste com **Test**: o e-mail deve chegar à caixa de entrada (não ao spam). Se cair no spam, confira SPF, DKIM e DMARC.
Os alertas só dizem qual monitor caiu ou voltou e o status HTTP, sem dados financeiros.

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

| Situação                                     | HTTP | Corpo                              |
| -------------------------------------------- | ---- | ---------------------------------- |
| Tudo em dia                                  | 200  | payload completo com `"ok": true`  |
| Worker, backup, geração ou ensaio com erro   | 503  | payload completo com `"ok": false` |
| Banco antigo guardado há mais de 7 dias      | 503  | payload completo com `"ok": false` |
| Token errado ou ausente no pedido            | 401  | `{"ok": false}`                    |
| `OPS_HEALTH_TOKEN` não configurado (ou < 32) | 401  | `{"ok": false}`                    |

Payload: `{ ok, worker: { ok, status, ageSeconds, maxAgeSeconds }, backup: { ok, status, offsite, ageSeconds,
lastOkAgeSeconds, maxAgeSeconds }, jobs: { ok, status, ageSeconds, maxAgeSeconds, recurring, benefits }, restore: { ok, status, ageSeconds, maxAgeSeconds }, oldDatabases: { ok, status, count, ageSeconds, maxAgeSeconds } }`.
`restore.status` é `ok`, `failed` (o último ensaio falhou: 503 até um ensaio bom), `stale` (mais de 35 dias sem
ensaio, ajustável por `OPS_DRILL_MAX_AGE_SECONDS`; 503), `invalid` (503) ou `missing` (ainda não houve ensaio; não é
falha). Para recuperar: `docker compose logs backup | grep ensaio`, corrija e rode `docker compose exec backup ensaio.sh`.
`oldDatabases.status` é `ok`, `overdue` (há banco antigo guardado há mais de 7 dias; 503), `failed` (a última conferência não
conseguiu ler tudo; 503), `stale` (mais de 26 h sem conferência; 503), `invalid` (503) ou `missing` (ainda não houve
conferência; não é falha). Para resolver um `overdue`: `docker compose logs backup | grep banco-antigo` mostra os nomes;
confira com a Família se está tudo certo, apague com `familia-restaurar.sh descartar <household_id> <banco>` ([GUIA](GUIA.md)) e
rode `docker compose exec backup banco-antigo.sh`, que atualiza a monitoria na hora.
`jobs.status` é `ok`, `failed` (a última geração teve erro: 503 até uma execução boa), `stale` (a última geração é mais
velha que o limite: a geração diária parou; 503), `invalid` (arquivo fora do formato ou que existe mas não pode ser lido; 503) ou `missing` (o arquivo não existe: ainda não rodou desde a publicação; **não** é falha, `ok` continua `true`). Se a
geração falhou e também está velha, vale `failed`. A idade conta do `timestamp` gravado no arquivo. `worker.status` é
`ok`, `stale` ou `missing`; `backup.status` é `ok`, `stale`, `error`, `offsite_error`, `missing` ou `invalid`. Os
limites padrão são 900 s para o worker, 93600 s (26 h; o backup roda todo dia às 03:00) para o backup e 93600 s (26 h;
a geração roda todo dia às 00:05) para a geração, ajustáveis por `OPS_WORKER_MAX_AGE_SECONDS`,
`OPS_BACKUP_MAX_AGE_SECONDS` e `OPS_JOBS_MAX_AGE_SECONDS`.

**Recuperar depois de uma falha na geração (`jobs.status` `failed` ou `stale`).** O job não tenta de novo na hora: uma
falha num fixo ou benefício entra em `failed` e o job termina normalmente. O 503 dura até a próxima geração boa, às
00:05, ou até o worker reiniciar (ele gera de novo ao subir). Depois de corrigir a causa (por exemplo, o banco que caiu
por um instante), rode `docker compose restart worker` e confira `GET /api/health/ops`: `jobs.status` volta a `ok`.
Abrir uma tela do app também gera o que falta, mas não regrava o status do worker.

Como o 503 já marca o monitor como fora, a **Json Query** só confirma o corpo: expressão `ok`, valor esperado `true`.
Para uma regra explícita, use
`ok = true and worker.ageSeconds <= 900 and backup.ageSeconds <= 93600 and backup.status = "ok"`, com valor esperado
`true`. Na dev o off-site fica `skipped` (sem Drive), o que conta como ok.

## 5. Quem vigia o Kuma (dead-man externo)

Se o servidor de dev cair, o Kuma cai junto e ninguém avisa. Duas saídas:

- **Recomendado (grátis):** um check no [Healthchecks.io](https://healthchecks.io) (período 5 min, tolerância 10 min)
  com alerta por **e-mail** (a integração de e-mail do próprio Healthchecks.io, independente do Resend/Brevo, que
  segue avisando mesmo se o provedor de envio falhar), e no servidor de dev um cron que só pinga se o Kuma
  responder. Crie a conta, um check "Finah Kuma" com esses tempos e confirme o e-mail de alerta. O endereço do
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
| Chave só de envio (Resend ou Brevo)  | Kuma (Settings → Notifications → Email/SMTP)            | repositório, `.env` do app |
| `OPS_HEALTH_TOKEN` (um por ambiente) | `.env` da VPS e do servidor de dev + cabeçalho no Kuma  | repositório                |
| UUID do Healthchecks.io              | `~deploy/.config/hc-curl.conf` (600) no servidor de dev | repositório                |
