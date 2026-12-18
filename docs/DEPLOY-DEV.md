# Deploy da dev sem runner self-hosted

O `deploy-dev.yml` roda num runner da GitHub (`ubuntu-latest`), entra na tailnet como nó **efêmero** com a tag
`tag:ci` e manda por SSH **só o SHA** do commit. No servidor, a chave de deploy tem _forced command_: ela só executa
`/usr/local/bin/finah-dev-deploy` (cópia de `scripts/deploy-dev-remote.sh`), que:

1. aceita só um SHA de 40 caracteres hex que seja o **topo atual** da `origin/dev` (busca do repositório público;
   um commit antigo é ignorado, sem replay nem downgrade), com `git` sem hooks nem fsmonitor;
2. trava (um deploy por vez), guarda a imagem e o commit atuais;
3. faz o checkout, apaga os arquivos não rastreados (`git clean -fd`, sem `-x`: o que o `.gitignore` ignora fica; e
   `.env*`, `backups/`, `docker/backup/rclone/` e a trava `.deploy.lock` têm exclusão explícita, mesmo que o
   `.gitignore` mude), faz o build, roda o `migrate` com a versão anterior no ar e, só se ele passar, troca os
   containers; depois espera `127.0.0.1:3001/api/health` e todos os healthchecks. A saída do `migrate` fica em
   `~/finah-dev-migrate.log`, no servidor;
4. se algo falhar, volta o commit e a imagem anteriores, subindo containers só se eles chegaram a ser trocados (o
   banco não volta: migrações só andam para frente);
5. se der certo, limpa o Docker para o disco não encher: imagens sem etiqueta (`docker image prune -f`) e cache de
   build com mais de 7 dias (`docker builder prune -f --filter until=168h`). A imagem atual e a `finah-dev:previous`
   ficam. Se a limpeza falhar, só avisa no log.

O log do GitHub Actions é **público** (repo público): o script só mostra estado e código de saída dos containers,
nunca `docker compose logs`. Para investigar uma falha, entre no servidor e rode
`docker compose -p finah-dev logs --tail=100 app migrate worker`.

Por quê: o repositório é público e o servidor de dev é o mesmo host do OpenBot. Com um runner self-hosted, um
workflow vindo de PR (mesmo com aprovação) pode rodar código ali com um usuário do grupo `docker` (equivale a root).
Agora não há runner, não há `rsync` nem comando livre: quem tem a chave só consegue pedir "publique o commit X da
`dev`". Os segredos ficam no ambiente `development`, liberado só para a branch `dev`, e o workflow só dispara em
`push`/`workflow_dispatch` (nunca `pull_request_target`).

## Ordem segura (nada fica fora do ar)

1. **Antes do merge**: passos 1 a 4 abaixo (Tailscale, usuário de deploy com o script, segredos) e **proteger a
   branch `dev`** (Settings → Branches/Rulesets: exigir PR com os checks do CI, bloquear push direto e force push).
   Com este fluxo, todo commit que chega à `dev` é construído no servidor de dev, que é o mesmo host do OpenBot.
   O runner antigo continua instalado e não atrapalha.
2. **Merge do PR na `dev`**: o próprio merge já publica com o workflow novo. Conferir que o job "Publicar em dev"
   passou.
3. **Depois de um deploy verde pelo fluxo novo** (e com aviso ao CEO): passo 5 (remover o runner).
4. **Se algo der errado**: reverter o PR na `dev`. Enquanto o passo 5 não foi feito, o runner antigo volta a
   publicar sozinho.

## 1. Tailscale: tag e ACL

No painel do Tailscale → **Access controls**, inclua no policy file (ajuste ao que já existe). As regras somam:
substitua a regra ampla existente, não apenas acrescente a nova.

```jsonc
{
  "tagOwners": {
    "tag:ci": ["autogroup:admin"],
  },
  "hosts": {
    "finah-dev": "<ip-tailnet-do-servidor-de-dev>",
    // um nome para cada aparelho (e outro para o IPv6, se houver: ponha também esse nome em src)
    "meu-celular": "<ip-tailnet-do-celular>",
    "meu-pc": "<ip-tailnet-do-pc>",
  },
  "grants": [
    // seus aparelhos: origem por aparelho
    { "src": ["meu-celular", "meu-pc"], "dst": ["*"], "ip": ["*"] },
    // o CI só chega ao SSH do servidor de dev
    { "src": ["tag:ci"], "dst": ["finah-dev"], "ip": ["tcp:22"] },
  ],
  "tests": [{ "src": "tag:ci", "accept": ["finah-dev:22"], "deny": ["finah-dev:443"] }],
}
```

Regra de acesso amplo sempre com **origem por aparelho** (um nome em `hosts` para cada um), nunca `*`, grupo ou
usuário. Só aparelhos pessoais entram como origem (`src`) dessa regra, nunca servidor. Ao trocar ou registrar de novo um aparelho, atualize
o endereço em `hosts`.

**Tailscale SSH desligado no servidor de dev.** O Tailscale SSH atende a porta 22 da tailnet sem passar pelo `sshd`
e, portanto, sem o forced command. No servidor de dev:

```bash
sudo tailscale set --ssh=false
tailscale debug prefs | grep RunSSH   # deve mostrar "RunSSH": false
```

E no policy file, nenhuma regra do bloco `"ssh"` pode ter `tag:ci` (nem `"*"`) como origem.

## 2. Cliente OAuth do Tailscale

Painel do Tailscale → **Settings → OAuth clients** (em contas novas: **Trust credentials**) → novo cliente:

- escopo **Auth Keys: Write**;
- tag **`tag:ci`**.

Guarde o **Client ID** e o **Client secret** (aparecem uma vez só). Os nós criados por ele são efêmeros e somem
quando o job termina.

## 3. Usuário de deploy no servidor de dev

No servidor de dev (com `sudo`):

```bash
sudo adduser --disabled-password --gecos '' deploy
sudo usermod -aG docker deploy
sudo chown -R deploy:deploy /opt/finah-dev
```

Na sua máquina, gere uma chave só para isso (sem senha):

```bash
ssh-keygen -t ed25519 -N '' -C finah-dev-deploy -f finah-dev-deploy
```

Instale o script do deploy **fora do repositório** (assim um commit não muda o que a chave pode fazer). A partir de
uma cópia do repositório no servidor (ex.: a `/opt/finah-dev` depois do merge, ou um `git clone` temporário):

```bash
sudo install -m 755 -o root -g root scripts/deploy-dev-remote.sh /usr/local/bin/finah-dev-deploy
```

A chave autorizada fica **fora da home do `deploy`**, num arquivo de `root`. Se ela ficasse em
`/home/deploy/.ssh`, o próprio `deploy` (dono da home) poderia trocá-la e tirar o forced command; um processo do
build comprometido conseguiria isso. Autorize a chave **só a partir da tailnet**, com `restrict` (sem terminal nem
encaminhamentos) e o forced command:

```bash
sudo install -d -m 755 -o root -g root /etc/ssh/authorized_keys
echo 'restrict,from="100.64.0.0/10,fd7a:115c:a1e0::/48",command="/usr/local/bin/finah-dev-deploy" <conteúdo de finah-dev-deploy.pub>' \
  | sudo tee /etc/ssh/authorized_keys/deploy
sudo chown root:deploy /etc/ssh/authorized_keys/deploy && sudo chmod 640 /etc/ssh/authorized_keys/deploy
```

E no `sshd`, só para o usuário `deploy`: a chave vem desse arquivo e o forced command vale mesmo que alguém mude o
`authorized_keys` (crie `/etc/ssh/sshd_config.d/10-finah-deploy.conf`):

```text
Match User deploy
    AuthorizedKeysFile /etc/ssh/authorized_keys/%u
    ForceCommand /usr/local/bin/finah-dev-deploy
    PermitTTY no
    AllowTcpForwarding no
    AllowAgentForwarding no
    X11Forwarding no
```

Confira e aplique:

```bash
sudo sshd -T -C user=deploy,host=finah-dev,addr=100.64.0.1 | grep -iE 'authorizedkeysfile|forcecommand|permituserenvironment'
#   authorizedkeysfile /etc/ssh/authorized_keys/%u · forcecommand /usr/local/bin/finah-dev-deploy · permituserenvironment no
sudo systemctl reload ssh
```

`PermitUserEnvironment` precisa estar `no` (é o padrão; se aparecer `yes`, troque no `/etc/ssh/sshd_config`): assim
nenhuma variável do cliente chega ao script.

Se o `scripts/deploy-dev-remote.sh` mudar num PR futuro, reinstale a cópia com o mesmo `install` (o merge não a
atualiza sozinho), a partir do commit já mergeado na `dev`. Antes, confira com `sudo docker image ls finah-dev` que
`finah-dev:local` e `finah-dev:previous` existem: a limpeza só preserva imagens com etiqueta, então se as duas não
aparecerem, pare. Depois, o `sha256sum /usr/local/bin/finah-dev-deploy` tem que ser igual ao
`sha256sum scripts/deploy-dev-remote.sh` da `dev`.

No 1º deploy, o script transforma `/opt/finah-dev` num checkout git; `.env`, `backups/` e o
`rclone.conf` ficam onde estão, e o que sobrou do `rsync` e não está no commit (ex.: arquivos que um PR apagou do
git) é removido antes do build. O log do Actions mostra só quantos arquivos saíram, não os nomes.

Teste da sua máquina, pela tailnet: `ssh -i finah-dev-deploy deploy@<ip-tailnet-do-servidor-de-dev> teste` deve
responder `ERRO: uso: informe só o SHA completo...` (prova que a chave só roda o script). Para publicar à mão o topo
da `dev`: `ssh -i finah-dev-deploy deploy@<ip> "$(git ls-remote origin refs/heads/dev | cut -f1)"`.
Pegue a linha do known_hosts com `ssh-keyscan -t ed25519 <ip-tailnet-do-servidor-de-dev>`.

O usuário `deploy` no grupo `docker` continua equivalente a root no servidor de dev. Por isso a chave não tem shell:
só o forced command (no `authorized_keys` de `root` e no `ForceCommand` do `sshd`), só pela tailnet e só com o topo
da `dev`.

## 4. Segredos no GitHub

Settings → **Environments → development** → Environment secrets (de preferência no ambiente, não no repositório):

| Segredo                  | Valor                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `TS_OAUTH_CLIENT_ID`     | Client ID do passo 2                                                                             |
| `TS_OAUTH_SECRET`        | Client secret do passo 2                                                                         |
| `DEV_DEPLOY_HOST`        | IP do servidor de dev na tailnet (ou o nome MagicDNS `finah-dev`)                                |
| `DEV_DEPLOY_USER`        | `deploy`                                                                                         |
| `DEV_DEPLOY_SSH_KEY`     | conteúdo do arquivo `finah-dev-deploy` (chave privada; no servidor ela só roda o forced command) |
| `DEV_DEPLOY_KNOWN_HOSTS` | saída do `ssh-keyscan` do passo 3                                                                |

Em **Environment variables** do mesmo ambiente:

| Variável      | Valor                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| `DEV_APP_URL` | URL da dev na tailnet (`https://<nome>.<tailnet>.ts.net`), só o link do deploy |

No mesmo ambiente, em **Deployment branches and tags**, deixe só a `dev`. Assim os segredos só servem a jobs da `dev`.

Apague a cópia local da chave privada depois de colar (`rm finah-dev-deploy`).

## 5. Remover o runner self-hosted (só depois de um deploy verde)

1. GitHub → Settings → Actions → **Runners** → `finah-dev-vps` → **Remove**: a tela mostra o comando com o token
   de remoção.
2. No servidor de dev:

   ```bash
   cd /home/github-runner/actions-runner
   sudo ./svc.sh stop && sudo ./svc.sh uninstall
   sudo -u github-runner ./config.sh remove --token <token-da-tela>
   sudo gpasswd -d github-runner docker   # tira o acesso ao Docker
   sudo userdel -r github-runner          # opcional: apaga o usuário e /home/github-runner
   ```

3. Confira que a lista de runners do repositório ficou vazia e que o próximo push na `dev` publica normalmente.
