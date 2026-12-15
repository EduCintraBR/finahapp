# Ensaio e plano de volta — Fase 1 (banco central)

> **Aviso importante antes da publicação da fase 1:**
> A partir do momento em que a fase 1 entrar no ar, **qualquer troca de senha ou de verificação em duas etapas (2FA) passa a ser gravada apenas no banco central**. Se precisarmos voltar para a versão anterior após a publicação, essas trocas de senha ou 2FA feitas depois da atualização **se perdem na volta** (voltam a valer a senha e o 2FA anteriores) e todas as sessões serão encerradas por segurança (será preciso entrar de novo). Se alguma troca tiver sido feita por motivo de segurança, será necessário refazê-la após a volta. Durante a janela de atualização (entre o backfill e o corte final), ninguém deve trocar senha nem 2FA.

**Também se perdem na volta:** os códigos de recuperação do 2FA já gastos depois da publicação voltam a valer. Depois da volta, gere códigos novos para as duas contas.

**Situação: RASCUNHO (`EDU-89`).** O script ainda não rodou num Docker de verdade e tem passos pendentes. Não vale como ensaio aprovado.

A fase 1 passa o login das contas para um banco central (`finah_central`). Este documento descreve o ensaio numa cópia isolada do último dump de produção, a ordem da janela de publicação e o plano de volta para a fase 0.

## Pré-requisitos antes do ensaio

1. Fase 0 publicada em produção e estável.
2. PRs da fase 1 revisados (Arquiteto, Cibersecurity, QA), com CI verde.
3. Backup diário recente na VPS (`/opt/finah/backups/daily/finah-*.dump`).
4. Duas cópias do código em pastas separadas, **nunca** dentro de `/opt/finah`, num diretório só do `root` (`mkdir -m 700 /root/finah-ensaio`; não use `/tmp`, onde outro usuário pode trocar arquivos):
   - **meio** (ex.: `/root/finah-ensaio/meio`): tudo o que é publicado antes da `EDU-82`, com a `EDU-81` e sem a migração que fecha a cópia das contas.
   - Cada pasta é um clone limpo, do dono `root`, sem escrita para grupo ou outros, sem alteração local e com commit identificável. O script recusa (código `2`) pasta que não cumpra isso. Ele mostra o commit de `meio` e `fase1`: **a janela só publica esse mesmo conteúdo**. Mudou algo: novo ensaio. Conferir na janela, em cada publicação, com `git diff --quiet <commit ensaiado> <commit na main>`: saída diferente de 0 = novo ensaio (o merge muda o commit, não o conteúdo).
   - **fase 1** (ex.: `/root/finah-ensaio/fase1`): a fase 1 completa.
5. Espaço livre em disco: ao menos 2x o tamanho do banco + 1 GB, mais os dois builds.
6. `python3` instalado na VPS.
7. Rodar longe da meia-noite de São Paulo: a data de corte dos totais é fixada no início.

## Como rodar

O ensaio é executado pelo operador como `root` na VPS, em projeto Compose separado (`finah-ensaio-f1`), com portas locais próprias (`127.0.0.1:13010` e `127.0.0.1:15433`). Ele não altera `/opt/finah`, o `.env` de produção nem os backups, e não envia nada ao Google Drive.

```bash
sudo bash /root/finah-ensaio/fase1/scripts/ensaio-fase-1.sh \
  --prod-dir /opt/finah \
  --mid-dir /root/finah-ensaio/meio \
  --new-dir /root/finah-ensaio/fase1
```

Opções úteis:

- `--dump <arquivo>`: usa um dump específico (somente leitura; o script trabalha numa cópia).
- `--old-image <img:tag>`: imagem da fase 0 (padrão: `finah:local`).
- `--mid-image` e `--new-image <img:tag>`: imagens já construídas. A etiqueta começa com `<projeto>-`. Sem elas o script constrói `<projeto>-app:mid` e `<projeto>-app:new` e recusa rodar se já existirem (sobra de execução morta: `docker rmi`).
- `--project`, `--work-dir`, `--app-port`, `--db-port`, `--nginx-conf`: ver `--help`.

### Travas contra produção

Antes de criar qualquer pasta, volume ou contêiner, o script sai com código `2` se:

- o projeto for reservado (`finah`, `finah-prod`, `finah-dev`, `prod`, `production`), igual ao `name:` do Compose de produção, de um contêiner da produção, ou já existir;
- faltar uma das três versões de código, ou elas estiverem na etapa errada;
- a pasta temporária já existir, tiver `..` ou ficar dentro de uma pasta de produção ou de código;
- uma porta colidir com as da produção, ou uma etiqueta de imagem for de produção ou já existir;
- as pastas `--mid-dir` e `--new-dir` não forem clones limpos do `root` (ver os pré-requisitos);
- não houver dump de origem.

Depois, antes de subir cada etapa, confere o Compose renderizado: projeto, lista de serviços, volumes e redes do próprio projeto, pastas montadas só dentro do ensaio, portas só em `127.0.0.1`, sem `pid`/`ipc` do servidor, `devices`, `cap_add` nem volume com pasta do servidor (`driver_opts`), `RCLONE_REMOTE` vazio e o `backfill` só no perfil `backfill`. Falhou: código `1`, sem subir nada. O Compose roda sempre com ambiente limpo (`env -i`).

### O que a saída contém

Só `pass`, `FALHA`, contagens e tempos em segundos. Nenhum valor financeiro, nome, e-mail, senha, chave, hash de 64 caracteres ou endereço interno. O dump copiado é apagado logo depois da restauração.

| Código | Significado                                                                |
| ------ | -------------------------------------------------------------------------- |
| `3`    | `PARCIAL`: o que está pronto passou, mas há passo pendente. Não é aprovado |
| `2`    | trava: nada foi criado                                                     |
| `1`    | falha num passo                                                            |

Enquanto houver passo pendente, o script nunca sai com `0`.

## Etapas do ensaio

| Passo | O que faz                                                                                                                                            | Situação            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 0     | Travas                                                                                                                                               | pronto              |
| 1     | Fase 0 com a cópia do dump; usuários trocados por dados de teste; login com 2FA; retrato T0 (contagens por tabela e hash dos saldos)                 | pronto              |
| 2     | Aplicar a fase 1 sem copiar as contas tem que ser **recusado**                                                                                       | pronto              |
| 3     | Versão do meio: cópia das contas, `--conferir` igual, segunda rodada sem mudar nada                                                                  | pronto              |
| 4a    | Depois da fase 1, a cópia das contas é recusada sem gravar                                                                                           | pronto              |
| 4b/4c | Login pelo banco central; totais iguais a T0; guarda uma sessão da fase 1                                                                            | pronto              |
| 4d    | `app` e `worker` sem credencial privilegiada                                                                                                         | pronto              |
| 4e    | Banco central fora do ar: login e sessão recusados (a prova falha se o login for aceito); ao religar, saúde, worker e geração diária ok              | pronto              |
| 4f    | Conta bloqueada recusada; Família bloqueada recusada também nas telas `/` e `/lancamentos`                                                           | pronto              |
| 4h    | Volta automática `fase 1 → meio` (EDU-81): app e worker parados, salto nas sessões, cookie da fase 1 recusado, login novo, totais iguais a T0        | pronto              |
| 4g    | Criação de uma Família de teste pelo `provisioner`                                                                                                   | pendente (`EDU-87`) |
| 5     | Backup e ensaio de restauração dos dois bancos                                                                                                       | pendente (`EDU-88`) |
| 6     | Volta para a fase 0 (app e worker parados, salto nas sessões, só então sobe a fase 0); a sessão da fase 1 é recusada; login novo; totais iguais a T0 | pronto              |
| 7     | Reaplica a fase 1 na cópia (login só com código de recuperação, ver abaixo): login, escrita no banco, geração diária, totais iguais, `nginx` igual   | pronto              |
| 8     | Limpeza (roda também quando um passo falha)                                                                                                          | pronto              |

O ensaio que vale para a produção precisa dos passos 4g e 5 implementados e da fase 1 completa (inclusive `EDU-85` e `EDU-86`) em `--new-dir`. Por isso o script ainda não confere se `--new-dir` está completo: ele nunca sai com `0` e, quando os passos pendentes entrarem, essa conferência entra junto. O passo 5 também terá de guardar e restaurar a imagem do backup da fase 0 (ou provar que a nova funciona com o Compose da fase 0) e rodar um backup depois da volta.

**2FA no ensaio.** Cada login do ensaio usa um código de recuperação ainda não gasto (um por etapa; os códigos são de teste, trocados no passo 1). O código do aplicativo (TOTP) não é testado: a proteção contra repetição só aceita um código por janela de 30 segundos e o ensaio faz muitos logins. Na janela real, o passo 7 exige conferir o login com o **código do aplicativo** nas duas contas.

**Sessões na volta (por quê o salto).** As duas fases comparam a versão da sessão por igualdade, e na fase 1 trocar senha ou "sair de todos" soma 1 só no central. Por isso a volta soma um salto grande (`1000000`) em `users.session_version`, e não `1`: com `+ 1` o número de um usuário podia cair no de um cookie da fase 1. A ordem é sempre parar `app` e `worker`, rodar o SQL, conferir as linhas e só então subir a versão de destino. O ensaio prova com mutação que sem o SQL e com `+ 1` a etapa reprova.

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

O dev recebe os PRs um a um. Depois que a `EDU-81` for publicada no dev, e **antes** de juntar a `EDU-82` na `dev`, rode na VPS de dev:

```bash
cd /opt/finah-dev
docker compose -p finah-dev --profile backfill run --rm backfill
docker compose -p finah-dev --profile backfill run --rm backfill --conferir
```

Só siga se o `--conferir` mostrar `IGUAL` e o número de contas for igual ao de usuários. Sem a cópia, a migração da `EDU-82` é recusada e a publicação no dev falha.

## Janela de publicação em produção

Só depois do ensaio aprovado numa cópia real, com GO da Cibersecurity e ok escrito do CEO.

1. Conferir um backup recente. Confirmar que Eduardo e Viviane **não vão trocar senha nem 2FA** durante a janela (ver o aviso no topo).
2. Guardar uma cópia do Compose e da imagem da fase 0, para a volta:

   ```bash
   cd /opt/finah
   cp docker-compose.yml /root/docker-compose.yml.fase0
   docker tag finah:local finah:fase0
   ```

3. Publicar a **publicação 1** (lista fechada, sua própria branch e commit a partir da `main`): `EDU-80`, `EDU-81`, `EDU-88`, `EDU-86a`, `EDU-116`, `EDU-124` (item 2), `EDU-134`, `EDU-135` e `EDU-136`. O login continua como está.
4. Copiar as contas e conferir:

   ```bash
   cd /opt/finah
   docker compose --profile backfill run --rm backfill
   docker compose --profile backfill run --rm backfill --conferir
   ```

5. **Portão de parada:** só continuar se a saída for `IGUAL` e o número de contas for igual ao de usuários. Se der `DIFERENTE`, parar e não publicar a `EDU-82`.
6. Publicar a **publicação 2** (`EDU-82` e o restante aprovado, também com branch e commit próprios). O conteúdo das duas tem que ser o mesmo que foi ensaiado (commits mostrados pelo script): rodar `git diff --quiet <commit ensaiado> <commit na main>` em cada uma; saída diferente de 0 = parar e ensaiar de novo. O login passa para o banco central e a cópia é fechada.
7. Conferir o login com 2FA das duas contas e a saúde dos serviços.

## Plano de volta para a fase 0

Use se houver problema depois do passo 6 da janela.

0. **Antes de voltar**, no banco central, listar as contas e Famílias com status `blocked` e anotar cada uma. A fase 0 não conhece esse bloqueio: conta ou Família bloqueada volta a entrar. Para cada uma, decidir com o Arquiteto e a Cibersecurity (por exemplo, trocar a senha ou manter a fase 1 até resolver).
1. **Parar `app` e `worker` antes de qualquer outra coisa** (o `db` continua no ar):

   ```bash
   cd /opt/finah
   docker compose stop app worker
   ```

2. Voltar o Compose e a imagem da fase 0 (os guardados no passo 2 da janela), **sem subir nada**:

   ```bash
   cp /root/docker-compose.yml.fase0 docker-compose.yml
   docker tag finah:fase0 finah:local
   ```

3. **Obrigatório:** encerrar todas as sessões, no banco da Família, com o salto (não `+ 1`) e conferindo o número de linhas:

   ```bash
   docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     <<<'WITH u AS (UPDATE users SET session_version = session_version + 1000000 RETURNING 1) SELECT count(*) FROM u;'
   ```

   O número tem que ser igual ao de usuários. O SQL falhou ou o número não bate: **não subir** `app` nem `worker`.

4. Só agora subir a fase 0 e conferir que o app subiu e que o login com senha e 2FA funciona:

   ```bash
   docker compose up -d --no-build --remove-orphans
   ```

5. Pedir ao CEO - Finah as reversões na `main`, **das duas publicações, na ordem inversa** (primeiro a publicação 2, depois a 1), para o próximo deploy não reaplicar a fase 1.

Não é preciso restaurar dump nem apagar o banco central. Senha ou 2FA trocados depois da publicação se perdem (ver o aviso no topo).

### Se a publicação da `EDU-82` falhar sozinha

O deploy volta sozinho para a versão anterior (a do meio, `EDU-81`). Essa volta **não encerra as sessões**, e a cópia das contas pode já estar fechada. O operador acompanha a publicação até o fim e segue:

1. Conferir que a versão do meio está no ar.
2. **Obrigatório:** parar `app` e `worker`, rodar o mesmo SQL do salto do plano de volta acima (`+ 1000000`), conferir que o número de linhas é igual ao de usuários e só então religar. SQL falhou: não religar.
3. Conferir o login com senha e código do aplicativo nas duas contas.
4. Ninguém troca senha nem 2FA até nova decisão.
5. Não publicar a `EDU-82` de novo sem passo aprovado pelo Arquiteto e pela Cibersecurity.
6. Se a volta automática falhar ou for recusada, a publicação fica marcada como pendente e **só o Eduardo libera o próximo deploy**, depois de conferir o servidor.

Enquanto o passo 2 não roda, uma sessão da fase 1 pode valer na versão do meio: o intervalo tem que ser curto. O passo 4h do ensaio prova essa volta; voltar para a fase 1 depois dele serve só para continuar o ensaio e não prova que republicar em produção é seguro.

### Antes de qualquer republicação da fase 1

Não coberta por este roteiro: só com passos novos, aprovados pelo Arquiteto e pela Cibersecurity. No mínimo:

- `accounts.session_version` (central) tem que ficar **acima do maior valor das duas tabelas**. Somar o mesmo salto no central não serve: os números poderiam coincidir de novo.
- Igualar senha, 2FA e códigos de recuperação já usados entre `users` e `accounts`.
- Se a conferência do passo 5 da janela der `DIFERENTE`, ficar na versão do meio é seguro: o login segue como está. Refazer a cópia **não** resolve `DIFERENTE`: ela usa `ON CONFLICT DO NOTHING` e não corrige linha já copiada. Só voltar a tentar com um passo aprovado pelo Arquiteto e pela Cibersecurity, e conferir de novo sem publicar a `EDU-82` antes.
