# Ensaio e plano de volta — Fase 1 (banco central)

> **Aviso importante antes da publicação da fase 1:**
> A partir do momento em que a fase 1 entrar no ar, **qualquer troca de senha ou de verificação em duas etapas (2FA) passa a ser gravada apenas no banco central**. Se precisarmos voltar para a versão anterior após a publicação, essas trocas de senha ou 2FA feitas depois da atualização **se perdem na volta** (voltam a valer a senha e o 2FA anteriores) e todas as sessões serão encerradas por segurança (será preciso entrar de novo). Se alguma troca tiver sido feita por motivo de segurança, será necessário refazê-la após a volta. Durante a janela de atualização (entre o backfill e o corte final), ninguém deve trocar senha nem 2FA.

**Também se perdem na volta:** os códigos de recuperação do 2FA já gastos depois da publicação voltam a valer. Depois da volta, gere códigos novos para as duas contas.

**Situação: RASCUNHO (`EDU-89`).** O ensaio na CI usa dados inventados (ver "Ensaio na CI") e não substitui o ensaio numa cópia real: este ainda não foi feito. O passo 4g cobre a criação de Família pelo serviço `provisioner` com dados fictícios (consulta ao central pós-2FA).

A fase 1 passa o login das contas para um banco central (`finah_central`). Este documento descreve o ensaio numa cópia isolada de um dump de produção, indicado por quem roda, a ordem da janela de publicação e o plano de volta para a fase 0.

## Pré-requisitos antes do ensaio

1. Fase 0 publicada em produção e estável.
2. PRs da fase 1 revisados (Arquiteto, Cibersecurity, QA), com CI verde.
3. Backup diário recente na VPS (`/opt/finah/backups/daily/finah-*.dump`), escolhido por você e informado em `--dump`. Serve só a cópia do banco único da produção na fase 0, nunca a do banco central nem a de uma Família com banco próprio: o script não confere a origem do arquivo. Confira também a data antes de rodar.
4. Duas cópias do código em pastas separadas, **nunca** dentro de `/opt/finah`, num diretório só do `root` (`mkdir -m 700 /root/finah-ensaio`; não use `/tmp`, onde outro usuário pode trocar arquivos):
   - **meio** (ex.: `/root/finah-ensaio/meio`): tudo o que é publicado antes da `EDU-82`, com a `EDU-81` e sem a migração que fecha a cópia das contas.
   - Cada pasta é um clone limpo, do dono `root`, sem escrita para grupo ou outros, sem alteração local e com commit identificável. O script recusa (código `2`) pasta que não cumpra isso. Ele mostra o commit de `meio` e `fase1`: **a janela só publica esse mesmo conteúdo**. Mudou algo: novo ensaio. Conferir na janela, em cada publicação, com `git diff --quiet <commit ensaiado> <commit na main>`: saída diferente de 0 = novo ensaio (o merge muda o commit, não o conteúdo).
   - **fase 1** (ex.: `/root/finah-ensaio/fase1`): a fase 1 completa.
5. Espaço livre em disco: ao menos 2x o tamanho do banco + 1 GB, mais os dois builds.
6. `python3` instalado na VPS.
   Além disso, `meio` e `fase1` precisam ter `scripts/publicar.sh` e `scripts/deploy-guard.sh` (`EDU-151`); sem eles o ensaio recusa.
7. Rodar longe da meia-noite de São Paulo: a data de corte dos totais é fixada no início.

## Como rodar

O ensaio é executado pelo operador como `root` na VPS, em projeto Compose separado (`finah-ensaio-f1`), com portas locais próprias (`127.0.0.1:13010` e `127.0.0.1:15433`). Ele não altera `/opt/finah`, o `.env` de produção nem os backups, e não envia nada ao Google Drive.

```bash
sudo bash /root/finah-ensaio/fase1/scripts/ensaio-fase-1.sh \
  --prod-dir /opt/finah \
  --mid-dir /root/finah-ensaio/meio \
  --new-dir /root/finah-ensaio/fase1 \
  --dump /opt/finah/backups/daily/<arquivo>.dump
```

`--dump <arquivo>` é obrigatório: o script nunca escolhe o dump sozinho e, sem essa opção, para antes de criar qualquer coisa. O arquivo é somente leitura; o ensaio usa uma cópia dele na pasta temporária.

**O ensaio publica como o deploy (`EDU-151`).** Depois do retrato da fase 0, as duas publicações e a volta automática rodam o `publicar.sh` e o `deploy-guard.sh` do próprio código ensaiado (`meio` na publicação 1, `fase1` na 2), numa pasta que faz o papel de `/opt/finah`: o `migrate` roda primeiro, com a versão anterior no ar, e `app` e `worker` só são trocados se ele der certo. A volta não roda o `migrate`. Nada desses dois scripts é copiado para o ensaio. O agendamento do backup fica desligado no ensaio.

Opções úteis:

- `--old-image <img:tag>`: imagem da fase 0 (padrão: `finah:local`).
- `--old-backup-image <img:tag>`: imagem do backup da fase 0 (padrão: `finah-backup:local`). O ensaio preserva a imagem original e cria a etiqueta `<projeto>-backup:fase0`. Constrói `<projeto>-backup:mid` a partir de `--mid-dir` e `<projeto>-backup:new` a partir de `--new-dir`. Assim, cada etapa usa sua própria imagem sem substituir `finah-backup:local`.
- `--mid-image` e `--new-image <img:tag>`: imagens já construídas. A etiqueta começa com `<projeto>-`. Sem elas o script constrói `<projeto>-app:mid` e `<projeto>-app:new` e recusa rodar se já existirem (sobra de execução morta: `docker rmi`).
- `--project`, `--work-dir`, `--app-port`, `--db-port`, `--nginx-conf`: ver `--help`.

### Travas contra produção

Antes de criar qualquer pasta, volume ou contêiner, o script sai com código `2` se:

- o projeto for reservado (`finah`, `finah-prod`, `finah-dev`, `prod`, `production`), igual ao `name:` do Compose de produção, de um contêiner da produção, ou já existir;
- faltar uma das três versões de código, ou elas estiverem na etapa errada;
- `--mid-dir` ou `--new-dir` não tiver o `publicar.sh` e o `deploy-guard.sh` com modo de ensaio;
- o nome do projeto não contiver `ensaio`;
- a pasta temporária já existir, tiver `..` ou ficar dentro de uma pasta de produção ou de código;
- uma porta colidir com as da produção, ou uma etiqueta de imagem for de produção ou já existir;
- as pastas `--mid-dir` e `--new-dir` não forem clones limpos do `root` (ver os pré-requisitos);
- a pasta `docker/backup` diferir entre `--mid-dir` e `--new-dir` fora da inicialização revisada de `/ops-status/provisioner` em `entrypoint.sh`;
- faltar o diário de migrações (`drizzle/meta/_journal.json`) numa das três versões de código;
- `--dump` faltar, ou o arquivo indicado não existir ou não puder ser lido.

Depois, antes de subir cada etapa, confere o Compose renderizado: projeto, lista de serviços, volumes e redes do próprio projeto, pastas montadas só dentro do ensaio, portas só em `127.0.0.1`, sem `pid`/`ipc` do servidor, `devices`, `cap_add` nem volume com pasta do servidor (`driver_opts`), `RCLONE_REMOTE` vazio e o `backfill` só no perfil `backfill`. Falhou: código `1`, sem subir nada. O Compose roda sempre com ambiente limpo (`env -i`).

### O que a saída contém

Só `pass`, `FALHA`, contagens e tempos em segundos. Nenhum valor financeiro, nome, e-mail, senha, chave, hash de 64 caracteres ou endereço interno. O dump copiado é apagado logo depois da restauração.

| Código | Significado                                               |
| ------ | --------------------------------------------------------- |
| `0`    | `PASS`: todos os passos passaram (incluindo 4g e limpeza) |
| `2`    | trava: nada foi criado                                    |
| `1`    | falha num passo                                           |

Uma falha sai sempre com `1`, qualquer que seja o código do comando que falhou. O código `0` sozinho não aprova nada: a saída inteira tem que ser a esperada (saída `3` / `PARCIAL` do lote 4 não vale mais). Para conferir, guarde a saída num arquivo e rode `bash scripts/ci-confere-ensaio-fase-1.sh <código> <arquivo>`. Ele espera o que a CI monta: empate na data de criação e máquina sem `nginx`. Na VPS, as linhas `3_empate_sem_titular_recusado` (só existe com empate) e `nginx=igual` podem ser diferentes: confira essas duas à mão.

## Etapas do ensaio

| Passo | O que faz                                                                                                                                                                                                                                             | Situação |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 0     | Travas                                                                                                                                                                                                                                                | pronto   |
| 1     | Fase 0 com a cópia do dump; usuários trocados por dados de teste; login com 2FA; retrato T0 (contagens por tabela e hash dos saldos)                                                                                                                  | pronto   |
| 2     | Publicação 1 como no deploy. Depois, publicação 2 antes da cópia: o `migrate` é **recusado**, `app` e `worker` não são trocados e a volta repõe imagem e Compose sem tocar neles                                                                      | pronto   |
| 3     | Versão do meio: com empate, a cópia sem `--titular` é recusada sem gravar; cópia das contas, `--conferir` igual, segunda rodada sem mudar nada; `migrate` de novo, `schema_version` igual à versão da imagem e `--conferir` outra vez                 | pronto   |
| 4a    | Depois da fase 1, a cópia das contas é recusada sem gravar                                                                                                                                                                                            | pronto   |
| 4b/4c | Login pelo banco central; totais iguais a T0; guarda uma sessão da fase 1                                                                                                                                                                             | pronto   |
| 4d    | `app` e `worker` sem credencial privilegiada                                                                                                                                                                                                          | pronto   |
| 4e    | Banco central fora do ar: login e sessão recusados (a prova falha se o login for aceito); ao religar, saúde, worker e geração diária ok                                                                                                               | pronto   |
| 4f    | Conta bloqueada recusada; Família bloqueada recusada também nas telas `/` e `/lancamentos`                                                                                                                                                            | pronto   |
| 4g    | Serviço `provisioner` (consulta ao central pós-2FA, dados fictícios): credenciais/UID `1002:1002`, isolamento de `/ops-status`, ativação, banco com acesso restrito, recusa de `finah_*` e conta sem 2FA, repetição via `provision_retries` e limpeza | pronto   |
| 4h    | Volta automática `fase 1 → meio` (EDU-81) depois da troca, sem `migrate`; depois app e worker parados, salto nas sessões, cookie da fase 1 recusado, login novo, totais iguais a T0 e backup novo conferido na 1a                                     | pronto   |
| 5     | Backup do banco central e da Família 1 com a imagem da fase 1, cada um na sua pasta e com retrato, sem envio externo; `ensaio.sh` restaura os dois                                                                                                    | pronto   |
| 6     | Volta para a fase 0 pelo plano manual, sem `migrate` (app e worker parados, salto nas sessões, só então religa); sessão da fase 1 recusada; login novo; totais iguais a T0; backup conferido                                                          | pronto   |
| 7     | Reaplica a fase 1 na cópia (login só com código de recuperação, ver abaixo): login, escrita no banco, geração diária, totais iguais, `nginx` igual                                                                                                    | pronto   |
| 8     | Limpeza (roda também quando um passo falha)                                                                                                                                                                                                           | pronto   |

**Passo 4g.** Antes de construir as imagens, e de novo no passo 4, o script exige que `--new-dir` tenha o serviço `provisioner` no Compose (sem perfil extra, na lista fechada `db`, `migrate`, `backfill`, `app`, `worker`, `provisioner`, `backup`, `caddy`) e uso real de `provision-household` em `src/`. O teste usa dados fictícios separados da Família 1.

- Confere a identidade dos serviços, a montagem de `/ops-status` e a leitura do estado pelo app. O provisioner usa `1002:1002`. O app e o worker usam `1001:1001`.
- Após o 2FA, confere o titular, a conta principal e as categorias. O banco fica fechado para `PUBLIC` e `finah_admin`. O teste confere os privilégios mínimos de `finah_app` sobre tabelas, auditoria e migrações.
- Confere que a conta sem 2FA fica sem vínculo. Um nome de banco proibido deve gerar HTTP `503` com estado `failed` no provisioner. Após a repetição via `provision_retries`, o sinal deve voltar a `ok` antes da limpeza.
- Na volta para a 1a, o teste confere a saída do provisioner e a imagem de backup nova. Na volta para a fase 0, confere novamente a saída do serviço.

O ensaio que vale para a produção usa em `--mid-dir` e `--new-dir` os mesmos commits que serão publicados. O passo 5 precisa do backup por Família (`EDU-88` e `EDU-92`) em `--new-dir`: sem ele, reprova. Cada etapa constrói sua imagem de backup pelo SHA (`backup:mid` e `backup:new`), admitindo entre `--mid-dir` e `--new-dir` apenas a inicialização revisada de `/ops-status/provisioner` em `docker/backup/entrypoint.sh`.

**Retrato T0 e `bot_messages`.** As contagens por tabela e o hash dos totais têm que ser iguais a T0 nos passos 4b, 4h, 6 e 7. Só uma diferença é aceita, escrita por extenso no script: a migração `0013` apaga `public.bot_messages`. Vale só quando a `0013` está no diário do meio e não no da fase 0. Nesse caso a tabela tem que existir em T0 e tem que sumir: se ela ficar, o ensaio reprova. A linha `4b_bot_messages_apagada_pela_0013` mostra quantas linhas ela tinha. Qualquer outra tabela que suma, apareça ou mude de contagem reprova.

**Backup na volta.** O passo 6 confere as duas situações: (a) a imagem de backup nova com o Compose da fase 0, que é o que a volta automática do deploy deixa (ela devolve só o app e o Compose); o central e a Família 1 continuam nas pastas separadas; (b) a imagem de backup da fase 0 restaurada, que é o plano de volta manual; o dump volta para `daily/`. Nos dois casos o `ensaio.sh` restaura o que foi gravado.

**2FA no ensaio.** Cada login do ensaio usa um código de recuperação ainda não gasto (um por etapa; os códigos são de teste, trocados no passo 1). O código do aplicativo (TOTP) não é testado: a proteção contra repetição só aceita um código por janela de 30 segundos e o ensaio faz muitos logins. Na janela real, o passo 7 exige conferir o login com o **código do aplicativo** nas duas contas.

**Sessões na volta (por quê o salto).** As duas fases comparam a versão da sessão por igualdade, e na fase 1 trocar senha ou "sair de todos" soma 1 só no central. Por isso a volta soma um salto grande (`1000000`) em `users.session_version`, e não `1`: com `+ 1` o número de um usuário podia cair no de um cookie da fase 1. A ordem é sempre parar `app` e `worker`, rodar o SQL, conferir as linhas e só então subir a versão de destino. O ensaio prova com mutação que sem o SQL e com `+ 1` a etapa reprova.

### Ensaio na CI

`scripts/ci-ensaio-fase-0.sh` (workflow `ensaio-fase-0`, nas três versões do Docker Compose) monta um banco com dados inventados e roda este ensaio inteiro em Docker real. A fase 0 e a versão do meio têm o commit fixo no script; a fase 1 é o código do PR. O ponto de partida é o de produção: banco criado pelo código da fase 0 e imagem de backup da fase 0. Quando a publicação 1 tiver o commit final, trocar `MEIO_SHA`: a pasta `docker/backup` dela tem que ser idêntica à da fase 1 ou diferir apenas pela inicialização revisada de `/ops-status/provisioner` em `entrypoint.sh`, senão o ensaio para na trava.

O job só passa se `scripts/ci-confere-ensaio-fase-1.sh` aceitar a saída: código `0`, uma única linha `RESULTADO: PASS`, todas as linhas `pass` esperadas (incluindo `4g_provisioner` e `4h_backup_novo_na_1a`), na ordem, e nenhuma linha de falha, trava, pendência ou `PARCIAL`. Mudou uma linha de resultado no ensaio, mude a lista lá. Quando `FASE0_SHA` passar a um commit que já tem a migração `0013`, a linha `4b_bot_messages_apagada_pela_0013` deixa de sair: tire-a da lista no mesmo commit, senão o job reprova.

### Limpeza manual

Se o script morrer de forma abrupta (`kill -9`, queda da sessão SSH sem `tmux`), limpe só o que é do ensaio:

```bash
docker compose -p finah-ensaio-f1 down -v --remove-orphans
ls -d /tmp/finah-ensaio-f1.* 2>/dev/null   # conferir que são as pastas do ensaio
rm -rf /tmp/finah-ensaio-f1.*
docker image ls 'finah-ensaio-f1-*'        # apagar com docker rmi
docker ps -a --filter label=com.docker.compose.project=finah-ensaio-f1 -q | wc -l   # deve dar 0
docker volume ls --filter label=com.docker.compose.project=finah-ensaio-f1 -q | wc -l   # deve dar 0
```

Nunca rode isso com o projeto de produção.

## Ambiente de dev

O dev recebe os PRs um a um. O banco de dev vem do seed, com os dois usuários criados no mesmo instante: a cópia só roda com `--titular` (`EDU-148`). Depois que a `EDU-81` e a `EDU-148` forem publicadas no dev, e **antes** de juntar a `EDU-82` na `dev`, rode na VPS de dev:

Primeiro rode só a linha `read`, digite o e-mail do titular e tecle Enter (assim ele não fica no histórico do terminal). Depois, no mesmo terminal:

```bash
read -r TITULAR
```

```bash
cd /opt/finah-dev
docker compose -p finah-dev --profile backfill run --rm backfill --titular "$TITULAR"
docker compose -p finah-dev --profile backfill run --rm backfill --conferir --titular "$TITULAR"
```

Só siga se o `--conferir` mostrar `IGUAL` e o número de contas for igual ao de usuários. Sem a cópia, a migração da `EDU-82` é recusada e a publicação no dev falha.

## Janela de publicação em produção

Só depois do ensaio aprovado numa cópia real, com GO da Cibersecurity e ok escrito do CEO.

1. Conferir um backup recente. Confirmar que as duas pessoas com conta **não vão trocar senha nem 2FA** durante a janela (ver o aviso no topo).
2. Guardar uma cópia do Compose e da imagem da fase 0, para a volta:

   ```bash
   cd /opt/finah
   cp docker-compose.yml /root/docker-compose.yml.fase0
   docker tag finah:local finah:fase0
   docker tag finah-backup:local finah-backup:fase0
   ```

   As duas etiquetas têm que ser criadas **antes** da publicação 1: ela reconstrói `finah:local` e `finah-backup:local`.

3. Publicar a **publicação 1** (lista fechada, sua própria branch e commit a partir da `main`): `EDU-80`, `EDU-81`, `EDU-88`, `EDU-92`, `EDU-86a`, `EDU-116`, `EDU-124` (item 2), `EDU-134`, `EDU-135`, `EDU-136` e `EDU-148`. O login continua como está. O PR #213 não se junta na publicação 1: a `EDU-116` entra pelo #216.
4. Copiar as contas e conferir. O comando depende do que o ensaio escreveu no passo 1:
   - `empate: não`: como abaixo, sem `--titular` (o titular é o usuário mais antigo).
   - `empate: sim`: acrescentar `--titular "$TITULAR"` à cópia e a **todos** os `--conferir` deste guia. A comparação não diferencia maiúsculas. Primeiro rodar só o `read`, digitar o e-mail do titular e Enter (não fica no histórico); depois, no mesmo terminal:

     ```bash
     read -r TITULAR
     ```

     ```bash
     docker compose --profile backfill run --rm backfill --titular "$TITULAR"
     docker compose --profile backfill run --rm backfill --conferir --titular "$TITULAR"
     ```

   ```bash
   cd /opt/finah
   docker compose --profile backfill run --rm backfill
   docker compose --profile backfill run --rm backfill --conferir
   ```

   Depois da cópia, **rodar o `migrate` de novo**. A cópia não grava a versão do esquema da Família; sem este passo o app mostra "Em manutenção" e o worker pula a Família:

   ```bash
   docker compose run --rm --no-deps migrate
   docker compose run --rm --no-deps -T migrate node -p "require('./drizzle/meta/_journal.json').entries.at(-1).tag"
   docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -tA -U "$POSTGRES_USER" -d finah_central' \
     <<<'SELECT schema_version FROM households;'
   docker compose --profile backfill run --rm backfill --conferir
   ```

   A consulta tem que mostrar **uma linha, igual** à versão da imagem (a saída do `node -p`); preenchida com outro valor não serve. O `--conferir` repetido tem que continuar `IGUAL`.

5. **Portão de parada:** ler na linha `papéis` do `--conferir` que o nome ao lado de `titular` é o da pessoa combinada como titular. Se for outro, parar: não publicar a `EDU-82` (rodar a cópia de novo com outro e-mail não corrige). Além disso, só continuar se os dois `--conferir` derem `IGUAL`, o número de contas for igual ao de usuários e a `schema_version` for igual à versão da imagem. Se der `DIFERENTE`, parar e não publicar a `EDU-82`.
6. Publicar a **publicação 2** (`EDU-82` e o restante aprovado, também com branch e commit próprios). O conteúdo das duas tem que ser o mesmo que foi ensaiado (commits mostrados pelo script): rodar `git diff --quiet <commit ensaiado> <commit na main>` em cada uma; saída diferente de 0 = parar e ensaiar de novo. O login passa para o banco central e a cópia é fechada.
7. Conferir o login com 2FA das duas contas e a saúde dos serviços. Repetir o `node -p` e a consulta do passo 4: a `schema_version` tem que ser a da imagem da publicação 2.

## Plano de volta para a fase 0

Use se houver problema depois do passo 6 da janela.

0. **Antes de voltar**, no banco central, listar as contas e Famílias com status `blocked` e anotar cada uma. A fase 0 não conhece esse bloqueio: conta ou Família bloqueada volta a entrar. Para cada uma, decidir com o Arquiteto e a Cibersecurity (por exemplo, trocar a senha ou manter a fase 1 até resolver).
1. **Parar `app` e `worker` antes de qualquer outra coisa** (o `db` continua no ar):

   ```bash
   cd /opt/finah
   docker compose stop app worker
   ```

2. Voltar o Compose e as imagens da fase 0, do app e do backup (guardados no passo 2 da janela), **sem subir nada**:

   ```bash
   cp /root/docker-compose.yml.fase0 docker-compose.yml
   docker tag finah:fase0 finah:local
   docker tag finah-backup:fase0 finah-backup:local
   ```

3. **Obrigatório:** encerrar todas as sessões, no banco da Família, com o salto (não `+ 1`) e conferindo o número de linhas:

   ```bash
   docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     <<<'WITH u AS (UPDATE users SET session_version = session_version + 1000000 RETURNING 1) SELECT count(*) FROM u;'
   ```

   O número tem que ser igual ao de usuários. O SQL falhou ou o número não bate: **não subir** `app` nem `worker`.

4. Só agora subir a fase 0 e conferir que o app subiu e que o login com senha e 2FA funciona. A volta **não roda o `migrate`** (`EDU-151`: o banco só anda para frente, e a subida da versão anterior não pode depender dele):

   ```bash
   docker compose up -d --no-build --no-deps --remove-orphans app worker
   ```

5. **Rodar um backup e conferir** (a volta só termina com isto):

   ```bash
   docker compose up -d --no-build --no-deps --force-recreate backup
   docker compose exec -T backup backup.sh
   docker compose exec -T backup ensaio.sh
   ls -l backups/daily
   ```

   O `ensaio.sh` tem que terminar com `PASSOU` e `backups/daily` tem que ter um dump novo, com o `.retrato` ao lado. Com a imagem da fase 0, o banco central deixa de ser copiado; os dumps já feitos em `backups/central/` ficam.

6. Pedir ao CEO - Finah as reversões na `main`, **das duas publicações, na ordem inversa** (primeiro a publicação 2, depois a 1), para o próximo deploy não reaplicar a fase 1.

Não é preciso restaurar dump nem apagar o banco central. Senha ou 2FA trocados depois da publicação se perdem (ver o aviso no topo).

### Se a publicação 1 falhar sozinha

O deploy volta sozinho para a fase 0, mas devolve só o app e o Compose: a imagem de backup nova (com `EDU-88` e `EDU-92`) fica em `finah-backup:local`. O passo 6 do ensaio prova que ela funciona com o Compose da fase 0. Para voltar ao estado anterior por completo:

```bash
cd /opt/finah
docker tag finah-backup:fase0 finah-backup:local
```

Depois, fazer o passo 5 do plano de volta (backup e conferência).

### Se a publicação da `EDU-82` falhar sozinha

O deploy volta sozinho para a versão anterior (a do meio, `EDU-81`). Essa volta **não encerra as sessões**, e a cópia das contas pode já estar fechada. O operador acompanha a publicação até o fim e segue:

1. Conferir que a versão do meio está no ar.
2. **Obrigatório:** parar `app` e `worker`, rodar o mesmo SQL do salto do plano de volta acima (`+ 1000000`), conferir que o número de linhas é igual ao de usuários e só então religar, sem o `migrate`: `docker compose up -d --no-build --no-deps app worker`. SQL falhou: não religar.
3. Conferir o login com senha e código do aplicativo nas duas contas.
4. Ninguém troca senha nem 2FA até nova decisão.
5. Não publicar a `EDU-82` de novo sem passo aprovado pelo Arquiteto e pela Cibersecurity.
6. Se a volta automática falhar ou for recusada, a publicação fica marcada como pendente e **só a pessoa responsável pelo Finah libera o próximo deploy**, depois de conferir o servidor.

Enquanto o passo 2 não roda, uma sessão da fase 1 pode valer na versão do meio: o intervalo tem que ser curto. O passo 4h do ensaio prova essa volta; voltar para a fase 1 depois dele serve só para continuar o ensaio e não prova que republicar em produção é seguro.

### Antes de qualquer republicação da fase 1

Não coberta por este roteiro: só com passos novos, aprovados pelo Arquiteto e pela Cibersecurity. No mínimo:

- `accounts.session_version` (central) tem que ficar **acima do maior valor das duas tabelas**. Somar o mesmo salto no central não serve: os números poderiam coincidir de novo.
- Igualar senha, 2FA e códigos de recuperação já usados entre `users` e `accounts`.
- Se a conferência do passo 5 da janela der `DIFERENTE`, ficar na versão do meio é seguro: o login segue como está. Refazer a cópia **não** resolve `DIFERENTE`: ela usa `ON CONFLICT DO NOTHING` e não corrige linha já copiada. Só voltar a tentar com um passo aprovado pelo Arquiteto e pela Cibersecurity, e conferir de novo sem publicar a `EDU-82` antes.
