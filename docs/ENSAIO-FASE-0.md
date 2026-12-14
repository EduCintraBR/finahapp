# Ensaio e plano de volta — Fase 0 (papéis do Postgres)

Este documento descreve o ensaio obrigatório da fase 0 (`EDU-79`) numa cópia isolada do último dump de produção e o plano de volta caso seja necessário reverter após a publicação.

A fase 0 não altera nenhuma tela: ela cria os papéis `finah_app`, `finah_provisioner` e `finah_admin` (`EDU-76`), passa `app` e `worker` para `finah_app` e `migrate` para `finah_provisioner` (`EDU-77`), e bloqueia `db:seed` em produção (`EDU-78`).

## Pré-requisitos antes do ensaio

1. PRs da fase 0 (`EDU-76`, `EDU-77` e `EDU-78`) revisados, com CI verde e mesclados na `dev`.
2. Backup diário recente disponível na VPS (`/opt/finah/backups/daily/finah-*.dump`).
3. Uma cópia do código da fase 0 numa pasta separada na VPS (ex.: `/tmp/finah-fase0`), **nunca** dentro de `/opt/finah`.
4. Espaço livre em disco para o banco temporário da cópia (~2x o tamanho do banco + 1 GB) e para o build da imagem efêmera.
5. `python3` instalado na VPS (o script lê o Compose renderizado com ele).
6. Rodar longe da meia-noite de São Paulo: a data de corte (`CUT_DATE`) é fixada no início, e virar o dia no meio do ensaio faz a geração diária e o retrato dos totais divergirem.

## Como rodar o ensaio na VPS

O ensaio deve ser executado pelo operador como `root` na VPS, em projeto Compose separado (`finah-ensaio-f0`), usando portas locais distintas (`127.0.0.1:13000` e `127.0.0.1:15432`) e pasta temporária isolada. Ele **nunca** altera `/opt/finah`, o `.env` de produção, os backups reais nem envia arquivos ao Google Drive (`RCLONE_REMOTE` fica vazio no ensaio).

```bash
sudo bash /tmp/finah-fase0/scripts/ensaio-fase-0.sh \
  --prod-dir /opt/finah \
  --new-dir /tmp/finah-fase0
```

Opções úteis:

- `--dump <arquivo>`: usa um dump específico (somente leitura; o script faz uma cópia local dentro da pasta temporária).
- `--old-image <img:tag>`: imagem da versão atual em produção (padrão: `finah:local`).
- `--new-image <img:tag>`: usa uma imagem já construída da fase 0 em vez de fazer build durante o ensaio. Sem essa opção, o script sempre constrói `<projeto>-app:new` e **falha** se essa etiqueta já existir (sobra de execução morta): remova com `docker rmi` e rode de novo.
- `--project <nome>`: nome do projeto Compose separado (padrão: `finah-ensaio-f0`).
- `--work-dir <pasta>`: pasta temporária do ensaio. Tem que **não existir**, a pasta pai tem que existir e o caminho não pode ter `..`; o script a cria e só ele a apaga no fim. Pasta existente é recusada, para a limpeza nunca apagar dados de outra pessoa.
- `ENS_BACKUP_DIR=<pasta>` (variável de ambiente): pasta dos backups do ensaio. Também tem que não existir, a pasta pai tem que existir, o caminho não pode ter `..`, e não pode ser nem ficar dentro do `BACKUP_DIR` real do `.env` de produção.
- `ENS_OLD_BACKUP_IMAGE` e `ENS_NEW_BACKUP_IMAGE` (variáveis de ambiente): etiquetas das imagens de backup do ensaio. Têm que começar com `<projeto>-` (ex.: `finah-ensaio-f0-backup-old`).
- `--app-port <porta>` e `--db-port <porta>`: portas `127.0.0.1` usadas pelo ensaio (padrões: `13000` e `15432`).

### Trava contra produção

Antes de criar qualquer pasta, arquivo, volume ou contêiner, o script recusa a execução (código de saída `2`) se detectar qualquer uma das condições abaixo:

- `--project` (ou `COMPOSE_PROJECT_NAME`) igual a `finah`, `finah-prod`, `finah-dev`, `prod`, `production` ou ao campo `name:` do `docker-compose.yml` de produção;
- `--project` igual ao projeto de qualquer contêiner associado a `/opt/finah` ou a `--prod-dir`;
- `--project` já existente em qualquer contêiner Docker da máquina;
- `--work-dir` ou pasta de backups apontando para `/opt/finah`, `--prod-dir`, `--new-dir` ou subpastas deles;
- portas colidindo com `80`, `443`, `3000`, `3001`, `5432`, `5433` ou com `APP_PORT`/`DB_PORT` do `.env` de produção;
- `--new-image` ou as imagens de backup do ensaio com etiqueta igual a `finah:local`, `finah:previous`, `finah-backup:local` ou à `FINAH_IMAGE` do `.env` de produção (o ensaio nunca reetiqueta nem apaga imagem de produção);
- `--work-dir` ou pasta de backups que já existe, ou pasta de backups igual ou dentro do `BACKUP_DIR` real da produção;
- Compose renderizado (`docker compose config --format json`) com projeto diferente do `--project` isolado, serviço fora de `db`, `migrate`, `app`, `worker`, `backup`, pasta montada fora da pasta do ensaio, porta publicada fora de `127.0.0.1` ou diferente da porta do ensaio daquele serviço (só `app` e `db` publicam), volume ou rede `external` ou com nome que não começa com `<projeto>_`, `network_mode` ou `privileged`, ou `RCLONE_REMOTE` não vazio.

O Compose roda sempre com ambiente limpo (`env -i`): variáveis exportadas no shell do operador (`BACKUP_DIR`, `RCLONE_CONFIG_DIR`, `COMPOSE_PROFILES`) não vencem o arquivo de ambiente do ensaio.

### O que a saída contém

A saída imprime apenas `igual`/`diferente`, contagens por tabela, tempos da volta em segundos, flags booleanas de `pg_roles`, resumo de `pg_stat_activity` (usuário, `application_name` e contagem) e `pass`/`fail`. Nenhum valor financeiro, saldo, nome real, e-mail real, senha, chave ou endereço interno é exibido.

## Etapas do ensaio

1. **Versão atual (baseline):** sobe o Compose atual no projeto separado, restaura a cópia do dump, espera saúde de `app` e `worker` (com geração diária concluída) e mede as contagens das tabelas (`public` e `drizzle`) e um hash SHA-256 dos saldos e totais.
2. **Aplica fase 0 e confere igualdade:** sobe o Compose e a imagem da fase 0 no mesmo projeto separado, confirma `migrate` com saída `0`, compara contagens e hash dos totais (`igual`) e coleta as provas da Cibersecurity.
3. **Uso com o papel novo:** cria um usuário sintético efêmero na cópia isolada, testa login com 2FA (recusa sem código, aceita com código e abre `/` e `/lancamentos`), testa criação e exclusão de lançamento, lote/linha de importação e `INSERT` em `audit_log` como `finah_app`, confirma geração diária e executa `backup.sh` local + `ensaio.sh` (sem envio ao Drive).
4. **Volta só da imagem (Compose novo):** sobe a imagem anterior (`--old-image`) mantendo o Compose da fase 0 (mesmo fluxo da volta automática via `finah:previous` no `deploy.yml`) e confere: `migrate` com exit `0` (`passo4_migrate_exit`), a marca da guarda do `migrate` (`guarda_roles_ausente: sim` quando a imagem anterior não tem `dist/roles.mjs`; `n/a` quando já tem), `app` e `worker` sem a credencial do superusuário nem do provisioner (`passo4_env_app_worker`). Mede `tempo_volta_imagem_s` e roda o smoke de login + saúde.
   4b. **Volta automática completa com papéis ausentes:** roda **logo depois do passo 1** (e antes do passo 2), porque precisa do banco ainda **sem** os papéis, que é o caso em que o primeiro `roles.mjs` falha. Critério: Compose e imagem voltam juntos, ou a volta **falha fechada** (contêineres antigos de `app`/`worker` intactos e saudáveis), e **nunca** devolve o superusuário a `app`/`worker`:
   - **4b.1** força a falha do primeiro `roles.mjs` (Compose extra só do ensaio, com senha errada de superusuário só no `migrate`): o `up` tem que falhar, `migrate` sai com código diferente de `0`, os papéis continuam ausentes, `app` e `worker` seguem sendo os mesmos contêineres, rodando, e `/api/health` responde `200`.
   - **4b.2** reproduz a volta automática de hoje (Compose novo + imagem anterior) sem papéis: resultado `falha_fechada` (contêineres antigos intactos) ou `recriada_sem_privilegio` (recriados sem credencial privilegiada). Contêiner recriado com a senha do superusuário, ou aplicação fora do ar, reprova o ensaio.
   - **4b.3** volta completa (Compose e imagem anteriores juntos) sem papéis: sobe saudável; mede `tempo_volta_completa_sem_papeis_s`.
5. **Volta completa (imagem e Compose anteriores):** sobe a imagem anterior com o Compose anterior (voltando à conexão anterior), mede `tempo_volta_completa_s` e roda o smoke de login + saúde. Os passos 4 e 5 provam que a imagem antiga funciona com o esquema já migrado pela fase 0 (`imagem_antiga_com_esquema_migrado: pass` e `imagem_antiga_com_esquema_migrado_compose_antigo: pass`).
6. **Reaplicação da fase 0:** aplica novamente a fase 0 (prova de idempotência do `roles.mjs` e das migrações), confere `migrate` com exit `0`, reconfere `pg_stat_activity`, roda o smoke de login + saúde e compara contagens por tabela e hash dos saldos/totais com o retrato tirado ao fim do passo 3 (`contagens_tabelas: igual`, `hash_totais: igual`). `audit_log` fica **fora** da igualdade, porque cada login grava uma linha; ele só pode crescer (`audit_log: pass (nao diminuiu)`).
7. **Limpeza garantida:** derruba o projeto separado com `down -v --remove-orphans`, remove apenas imagens efêmeras criadas pelo ensaio, apaga a pasta temporária e confirma `containers=0 volumes=0` (inclusive se algum passo anterior falhar).

Se o script morrer de forma abrupta (`kill -9`, queda da sessão SSH sem `tmux`), a limpeza automática pode não rodar. Limpeza manual, só do ensaio:

```bash
docker compose -p finah-ensaio-f0 down -v --remove-orphans
ls -d /tmp/finah-ensaio-f0.* 2>/dev/null   # conferir que são as pastas do ensaio
rm -rf /tmp/finah-ensaio-f0.*
docker ps -a --filter label=com.docker.compose.project=finah-ensaio-f0 -q | wc -l   # deve dar 0
docker volume ls --filter label=com.docker.compose.project=finah-ensaio-f0 -q | wc -l   # deve dar 0
```

Pastas informadas à mão e imagens do ensaio também ficam para trás. As pastas guardam a cópia do dump real:

```bash
rm -rf <pasta usada em --work-dir>        # só se usou a opção; conferir que é a do ensaio
rm -rf <pasta usada em ENS_BACKUP_DIR>    # só se usou a variável; conferir que é a do ensaio
docker images --filter 'reference=finah-ensaio-f0-*'   # conferir a lista
docker rmi finah-ensaio-f0-app:new finah-ensaio-f0-backup:old finah-ensaio-f0-backup:new
```

Se usou outro `--project`, troque o nome (inclusive no prefixo das imagens). Nunca rode isso com o projeto de produção.

## Matriz das 10 provas obrigatórias

| #   | Prova                                                                                                                                                                                  | Onde é verificada                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | PR com revisão e GO da Cibersecurity no HEAD exato + CI verde                                                                                                                          | Antes do ensaio e antes da publicação                                                                                 |
| 2   | `pg_roles` (`finah_app`, `finah_provisioner`, `finah_admin`) e `CONNECT` revogado de `PUBLIC` e `finah_admin`                                                                          | Automática no script (`prova_2_pg_roles`)                                                                             |
| 3   | Donos em `public`/`drizzle` fora de `finah_app`, `pgboss` funcional, sem `GRANT` para `PUBLIC`, DML restrito + recusas reais (`CREATE TABLE`, `DROP TABLE`, `UPDATE/DELETE audit_log`) | Automática no script (`prova_3_donos_permissoes`)                                                                     |
| 4   | `pg_stat_activity` sem conexão de superusuário para `app`/`worker`, e ausência de senhas privilegiadas no ambiente dos contêineres                                                     | Automática no script (`prova_4_pg_stat_activity`, `prova_4_env_containers`); repetir `pg_stat_activity` após publicar |
| 5   | Login com 2FA, criação/exclusão de lançamento e importação de teste como `finah_app`, geração diária, `migrate` com dono, backup local e `ensaio.sh` com saldos batendo                | Automática no script (`passo 3`)                                                                                      |
| 6   | Volta só da imagem e volta completa testadas com tempo medido e plano de volta documentado                                                                                             | Automática no script (`passo 4` e `passo 5`) + este documento                                                         |
| 7   | `password_encryption = scram-sha-256`, `log_statement` sem DDL, e 0 ocorrências de `CREATE/ALTER ROLE ... PASSWORD` ou senhas nos logs; senhas reais geradas fora do repo              | Automática no script (`prova_7_senhas_logs`) + preparo do `.env` pelo operador                                        |
| 8   | Portas do host antes/depois iguais, `docker compose config` sem `ports` novos, `db` só em `127.0.0.1`, nginx e `pg_hba.conf` inalterados                                               | Automática no script (`prova_8_exposicao`)                                                                            |
| 9   | `db:seed` recusado com `NODE_ENV=production` ou removido da imagem de produção                                                                                                         | Automática no script (`prova_9_db_seed_producao`)                                                                     |
| 10  | `finah-ops status` e `logs` sem erro, sem senha e sem valores financeiros após publicar                                                                                                | Pós-publicação na produção                                                                                            |

---

## Plano de volta da fase 0

### Por que voltar atrás é seguro

- A fase 0 não apaga nem altera tabelas, colunas ou dados de negócio.
- Os papéis (`finah_app`, `finah_provisioner`, `finah_admin`) e a troca de dono dos objetos de `public`/`drizzle` **não atrapalham** a versão anterior: na volta completa, a versão anterior volta a conectar como superusuário, que ignora dono e permissão.
- A volta automática só da imagem (`finah:previous`) também funciona porque o código anterior do `app` e do `worker` só executa DML (nenhum `CREATE`/`ALTER`/`DROP`/`TRUNCATE` fora das migrações), desde que o `migrate` no Compose novo aceite a imagem anterior sem `dist/roles.mjs` (validado no passo 4 do ensaio).
- **Limite conhecido da volta só de imagem:** se o primeiro `roles.mjs` falhar, os papéis não existem, o `migrate` antigo não entra como provisioner e `app`/`worker` novos não sobem (a volta automática de hoje falha fechada e os contêineres antigos continuam de pé). Nesse caso a volta correta é **Compose e imagem juntos**, ou falhar fechada com os contêineres antigos ainda de pé; **nunca** devolver o superusuário a `app`/`worker`. O passo 4b do ensaio prova esse comportamento. Hoje o `deploy.yml` só confere se as 2 senhas existem no `.env` (EDU-77); a trava de formato (só letras e números, tamanho mínimo, 3 senhas distintas) e a volta automática completa ficam na EDU-114, pré-requisito da produção da fase 0.
- **Regra do superusuário (EDU-114):** devolver `app`/`worker` ao superusuário só é permitido **na primeira publicação da fase 0**, restaurando a cópia fiel do Compose anterior (copiada no servidor antes de enviar o novo, conferida por hash). Depois do primeiro deploy bem-sucedido da fase 0, a volta nunca mais devolve o superusuário: se só restar esse caminho, a volta termina vermelha, avisa, e a nova tentativa só com o Eduardo presente.
- Os papéis novos permanecem criados no Postgres, sem uso, sem impacto nos dados ou no backup.

### Opção A — Volta rápida (só a imagem anterior, mantendo o Compose novo)

É o caminho automático executado pelo workflow `deploy.yml` se o healthcheck falhar durante a publicação, e também pode ser disparado manualmente na VPS caso o problema seja apenas na imagem nova:

```bash
cd /opt/finah
docker image inspect finah:previous >/dev/null
docker tag finah:previous finah:local
docker compose up -d --no-build
```

Conferir em seguida:

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/api/health
```

### Opção B — Volta completa (imagem e Compose anteriores)

Use esta opção se o problema estiver nos papéis, permissões ou no `docker-compose.yml` da fase 0. Ela restaura o estado anterior de conexão ao banco sem perder dados:

1. No GitHub, reverta o merge da fase 0 na `main` (ou rode o workflow `Deploy` no commit anterior da `main` após `git revert`), o que reenvia o `docker-compose.yml` anterior e reconstroi a versão anterior; **ou**, para restauração imediata direto na VPS (caso precise agir antes do pipeline terminar):
   - Tenha uma cópia prévia do `/opt/finah/docker-compose.yml` salva antes da publicação (ex.: `/root/docker-compose.yml.pre-fase0`, permissão `0600`).
   - Restaure o arquivo e suba com a imagem anterior:

```bash
cd /opt/finah
cp /root/docker-compose.yml.pre-fase0 /opt/finah/docker-compose.yml
docker tag finah:previous finah:local
docker compose up -d --no-build --remove-orphans
```

2. Conferir saúde e login:

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/api/health
```

3. Depois da estabilização, sincronizar a `main` no GitHub (revertendo o PR) para que o próximo deploy não reaplique a fase 0 por engano.

> Não é necessário restaurar dump nem apagar os papéis `finah_app`, `finah_provisioner` ou `finah_admin` durante a volta: eles ficam inativos no Postgres e podem ser reaproveitados numa nova tentativa.

## Roteiro de publicação (somente após ensaio, GO e ok do CEO)

1. **Antes da publicação:** o operador salva uma cópia local de `/opt/finah/docker-compose.yml` em `/root/docker-compose.yml.pre-fase0` e adiciona ao `/opt/finah/.env` as duas senhas novas geradas fora do repositório (apenas letras e números, sem `$`, `@`, `:`, `/` ou `#`):
   - `FINAH_APP_DB_PASSWORD`
   - `FINAH_PROVISIONER_DB_PASSWORD`
2. **Publicação:** somente com ensaio aprovado, GO da Cibersecurity, ok escrito do CEO e o operador disponível para eventual volta (evitar publicar entre 24/12 e 03/01 sem o operador disponível).
3. **Conferência pós-publicação (prova 4 e prova 10):**
   - Conferir `pg_stat_activity` na produção confirmando `app` e `worker` conectados como `finah_app` (zero conexões de superusuário de `app`/`worker`).
   - Rodar `finah-ops status` e conferir `logs` sem erros, sem senhas e sem valores financeiros.
   - Fazer um login real no app e confirmar que a navegação principal abre normalmente.
