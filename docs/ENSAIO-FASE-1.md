# Ensaio e plano de volta — Fase 1 (banco central)

> **Aviso importante antes da publicação da fase 1:**
> A partir do momento em que a fase 1 entrar no ar, **qualquer troca de senha ou de verificação em duas etapas (2FA) passa a ser gravada apenas no banco central**. Se precisarmos voltar para a versão anterior após a publicação, essas trocas de senha ou 2FA feitas depois da atualização **se perdem na volta** (voltam a valer a senha e o 2FA anteriores) e todas as sessões serão encerradas por segurança (será preciso entrar de novo). Se alguma troca tiver sido feita por motivo de segurança, será necessário refazê-la após a volta. Durante a janela de atualização (entre o backfill e o corte final), ninguém deve trocar senha nem 2FA.

**Situação: RASCUNHO (`EDU-89`).** O script ainda não rodou num Docker de verdade e tem passos pendentes. Não vale como ensaio aprovado.

A fase 1 passa o login das contas para um banco central (`finah_central`). Este documento descreve o ensaio numa cópia isolada do último dump de produção, a ordem da janela de publicação e o plano de volta para a fase 0.

## Pré-requisitos antes do ensaio

1. Fase 0 publicada em produção e estável.
2. PRs da fase 1 revisados (Arquiteto, Cibersecurity, QA), com CI verde.
3. Backup diário recente na VPS (`/opt/finah/backups/daily/finah-*.dump`).
4. Duas cópias do código em pastas separadas, **nunca** dentro de `/opt/finah`:
   - **meio** (ex.: `/tmp/finah-f1-meio`): tudo o que é publicado antes da `EDU-82`, com a `EDU-81` e sem a migração que fecha a cópia das contas.
   - **fase 1** (ex.: `/tmp/finah-fase1`): a fase 1 completa.
5. Espaço livre em disco: ao menos 2x o tamanho do banco + 1 GB, mais os dois builds.
6. `python3` instalado na VPS.
7. Rodar longe da meia-noite de São Paulo: a data de corte dos totais é fixada no início.

## Como rodar

O ensaio é executado pelo operador como `root` na VPS, em projeto Compose separado (`finah-ensaio-f1`), com portas locais próprias (`127.0.0.1:13010` e `127.0.0.1:15433`). Ele não altera `/opt/finah`, o `.env` de produção nem os backups, e não envia nada ao Google Drive.

```bash
sudo bash /tmp/finah-fase1/scripts/ensaio-fase-1.sh \
  --prod-dir /opt/finah \
  --mid-dir /tmp/finah-f1-meio \
  --new-dir /tmp/finah-fase1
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
- não houver dump de origem.

Depois, antes de subir cada etapa, confere o Compose renderizado: projeto, lista de serviços, volumes e redes do próprio projeto, pastas montadas só dentro do ensaio, portas só em `127.0.0.1`, `RCLONE_REMOTE` vazio e o `backfill` só no perfil `backfill`. Falhou: código `1`, sem subir nada. O Compose roda sempre com ambiente limpo (`env -i`).

### O que a saída contém

Só `pass`, `FALHA`, contagens e tempos em segundos. Nenhum valor financeiro, nome, e-mail, senha, chave ou endereço interno.

| Código | Significado                                                                |
| ------ | -------------------------------------------------------------------------- |
| `3`    | `PARCIAL`: o que está pronto passou, mas há passo pendente. Não é aprovado |
| `2`    | trava: nada foi criado                                                     |
| `1`    | falha num passo                                                            |

Enquanto houver passo pendente, o script nunca sai com `0`.

## Etapas do ensaio

| Passo | O que faz                                                                                                                            | Situação            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| 0     | Travas                                                                                                                               | pronto              |
| 1     | Fase 0 com a cópia do dump; usuários trocados por dados de teste; login com 2FA; retrato T0 (contagens por tabela e hash dos saldos) | pronto              |
| 2     | Aplicar a fase 1 sem copiar as contas tem que ser **recusado**                                                                       | pronto              |
| 3     | Versão do meio: cópia das contas, `--conferir` igual, segunda rodada sem mudar nada                                                  | pronto              |
| 4a    | Depois da fase 1, a cópia das contas é recusada sem gravar                                                                           | pronto              |
| 4b/4c | Login pelo banco central; totais iguais a T0; guarda uma sessão da fase 1                                                            | pronto              |
| 4d    | `app` e `worker` sem credencial privilegiada                                                                                         | pronto              |
| 4e    | Banco central fora do ar: login e sessão recusados                                                                                   | pronto              |
| 4f    | Conta ou Família bloqueada é recusada                                                                                                | pronto              |
| 4g    | Criação de uma Família de teste pelo `provisioner`                                                                                   | pendente (`EDU-87`) |
| 5     | Backup e ensaio de restauração dos dois bancos                                                                                       | pendente (`EDU-88`) |
| 6     | Volta para a fase 0 e encerramento das sessões; a sessão da fase 1 é recusada; login novo; totais iguais a T0                        | pronto              |
| 7     | Reaplica a fase 1 na cópia: login, escrita no banco, geração diária, totais iguais, `nginx` igual                                    | pronto              |
| 8     | Limpeza (roda também quando um passo falha)                                                                                          | pronto              |

O ensaio que vale para a produção precisa dos passos 4g e 5 implementados e da fase 1 completa (inclusive `EDU-85` e `EDU-86`) em `--new-dir`.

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

3. Publicar tudo até a `EDU-81`. O login continua como está.
4. Copiar as contas e conferir:

   ```bash
   cd /opt/finah
   docker compose --profile backfill run --rm backfill
   docker compose --profile backfill run --rm backfill --conferir
   ```

5. **Portão de parada:** só continuar se a saída for `IGUAL` e o número de contas for igual ao de usuários. Se der `DIFERENTE`, parar e não publicar a `EDU-82`.
6. Publicar a `EDU-82` e o restante aprovado. O login passa para o banco central e a cópia é fechada.
7. Conferir o login com 2FA das duas contas e a saúde dos serviços.

## Plano de volta para a fase 0

Use se houver problema depois do passo 6 da janela.

1. Voltar o Compose e a imagem da fase 0 (os guardados no passo 2 da janela):

   ```bash
   cd /opt/finah
   cp /root/docker-compose.yml.fase0 docker-compose.yml
   docker tag finah:fase0 finah:local
   docker compose up -d --no-build --remove-orphans
   ```

2. **Obrigatório:** encerrar todas as sessões, no banco da Família:

   ```bash
   docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     <<<'UPDATE users SET session_version = session_version + 1;'
   ```

3. Conferir que o app subiu e que o login com senha e 2FA funciona.
4. Pedir ao CEO - Finah a reversão do PR na `main`, para o próximo deploy não reaplicar a fase 1.

Não é preciso restaurar dump nem apagar o banco central. Senha ou 2FA trocados depois da publicação se perdem (ver o aviso no topo).

**Publicar a fase 1 de novo depois de uma volta em produção não está coberto por este roteiro.** Só com passos novos, aprovados pelo Arquiteto e pela Cibersecurity.
