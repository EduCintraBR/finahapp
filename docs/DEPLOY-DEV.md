# Deploy da dev sem runner self-hosted

O `deploy-dev.yml` roda num runner da GitHub (`ubuntu-latest`), entra na tailnet como nó **efêmero** com a tag
`tag:ci` e manda por SSH **só o SHA** do commit. No servidor, a chave de deploy tem _forced command_: ela só executa
`/usr/local/bin/finah-dev-deploy` (cópia de `scripts/deploy-dev-remote.sh`), que:

1. aceita só um SHA de 40 caracteres hex que esteja na `origin/dev` (busca do repositório público);
2. trava (um deploy por vez), guarda a imagem e o commit atuais;
3. faz o checkout, `docker compose -p finah-dev up -d --build`, espera `127.0.0.1:3001/api/health` e todos os
   healthchecks dos containers;
4. se algo falhar, volta o commit e a imagem anteriores (o banco não volta: migrações só andam para frente).

Por quê: o repositório é público e o servidor de dev é o mesmo host do OpenBot. Com um runner self-hosted, um
workflow vindo de PR (mesmo com aprovação) pode rodar código ali com um usuário do grupo `docker` (equivale a root).
Agora não há runner, não há `rsync` nem comando livre: quem tem a chave só consegue pedir "publique o commit X da
`dev`". Os segredos ficam no ambiente `development`, liberado só para a branch `dev`, e o workflow só dispara em
`push`/`workflow_dispatch` (nunca `pull_request_target`).

## Ordem segura (nada fica fora do ar)

1. **Antes do merge**: passos 1 a 4 abaixo (Tailscale, usuário de deploy com o script, segredos). O runner antigo
   continua instalado e não atrapalha.
2. **Merge do PR na `dev`**: o próprio merge já publica com o workflow novo. Conferir que o job "Publicar em dev"
   passou.
3. **Depois de um deploy verde pelo fluxo novo** (e com aviso ao CEO): passo 5 (remover o runner).
4. **Se algo der errado**: reverter o PR na `dev`. Enquanto o passo 5 não foi feito, o runner antigo volta a
   publicar sozinho.

## 1. Tailscale: tag e ACL

No painel do Tailscale → **Access controls**, inclua no policy file (ajuste ao que já existe):

```jsonc
{
  "tagOwners": {
    "tag:ci": ["autogroup:admin"],
  },
  "hosts": {
    "finah-dev": "<ip-tailnet-do-servidor-de-dev>",
  },
  "grants": [
    // seus aparelhos continuam como hoje
    { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
    // o CI só chega ao SSH do servidor de dev
    { "src": ["tag:ci"], "dst": ["finah-dev"], "ip": ["tcp:22"] },
  ],
  "tests": [{ "src": "tag:ci", "accept": ["finah-dev:22"], "deny": ["finah-dev:443"] }],
}
```

Atenção: se o policy file ainda tem a regra padrão que libera tudo para todos (`"src": ["*"]`), troque-a pela de
`autogroup:member` acima. Com `"*"`, o nó do CI também alcançaria os seus outros aparelhos.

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
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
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

Autorize a chave **só a partir da tailnet**, com `restrict` (sem terminal nem encaminhamentos) e o forced command:

```bash
echo 'restrict,from="100.64.0.0/10,fd7a:115c:a1e0::/48",command="/usr/local/bin/finah-dev-deploy" <conteúdo de finah-dev-deploy.pub>' \
  | sudo tee /home/deploy/.ssh/authorized_keys
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys && sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

Se o `scripts/deploy-dev-remote.sh` mudar num PR futuro, reinstale a cópia com o mesmo `install` (o merge não a
atualiza sozinho). No 1º deploy, o script transforma `/opt/finah-dev` num checkout git; `.env`, `backups/` e o
`rclone.conf` são ignorados pelo git e ficam onde estão.

Teste da sua máquina, pela tailnet: `ssh -i finah-dev-deploy deploy@<ip-tailnet-do-servidor-de-dev> teste` deve
responder `ERRO: uso: informe só o SHA completo...` (prova que a chave só roda o script). Para publicar à mão o topo
da `dev`: `ssh -i finah-dev-deploy deploy@<ip> "$(git rev-parse origin/dev)"`.
Pegue a linha do known_hosts com `ssh-keyscan -t ed25519 <ip-tailnet-do-servidor-de-dev>`.

O usuário `deploy` no grupo `docker` continua equivalente a root no servidor de dev. Por isso a chave não tem shell:
só o forced command, só pela tailnet e só com um commit que já está na `dev`.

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
