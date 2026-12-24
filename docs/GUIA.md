# Finah — guia de uso e operação

Controle financeiro do casal: conta principal compartilhada, cartões de crédito e PWA.
Regras de negócio em [docs/SPEC.md](SPEC.md), fases em [docs/ROADMAP.md](ROADMAP.md), convenções de código em [CLAUDE.md](../CLAUDE.md).

## Desenvolvimento

Requisitos: Node 24+, pnpm (via `corepack enable`) e Docker (para o Postgres).

```bash
cp .env.example .env          # preencha POSTGRES_PASSWORD, FINAH_APP_DB_PASSWORD, FINAH_PROVISIONER_DB_PASSWORD, DATABASE_URL, CENTRAL_DATABASE_URL, AUTH_SECRET e os SEED_*
docker compose up -d db       # só o Postgres, em 127.0.0.1:5432
pnpm install
pnpm db:migrate               # papéis do Postgres, banco central (finah_central) e banco da Família
pnpm db:seed                  # os dois usuários, nos dois bancos
pnpm dev                      # http://localhost:3000
```

O `pnpm db:migrate` faz tudo o que o banco local precisa, na mesma ordem do Compose: papéis (`pnpm db:roles`), banco central (`pnpm db:central prepare`, `migrate` e `grants`), migrações do banco da Família e, no fim, os papéis de novo, para cobrir as tabelas novas. Se o banco central recusar, o comando para antes de aplicar as migrações do banco da Família. Pode rodar de novo à vontade. As contas e o login ficam no central: sem ele, o seed falha e ninguém entra.

**Seu banco local é de antes do banco central?** O `pnpm db:migrate` recusa quando já há usuários no banco da Família e o central ainda está vazio. Em desenvolvimento, o caminho é recriar o volume e refazer os passos acima: `docker compose down` + `docker volume rm finah_pgdata`. **Isso apaga todos os dados locais**; se algo neles importa, faça antes uma cópia com `docker compose exec -T db pg_dump -U finah -d finah -Fc > copia-local.dump`.

Armadilhas comuns no `.env` (o seed e o login falham sem uma mensagem clara):

- **`$` em valores**: o Docker Compose e o Next apagam o trecho `$ALGO`. Senhas de login com `$` vão entre aspas simples (`'...'`); a senha do Postgres deve ter só letras e números.
- **`AUTH_URL`** precisa de `https://` e só é usado na VPS; em dev, deixe comentado.
- Mudou `POSTGRES_PASSWORD` depois do primeiro `docker compose up`? O Postgres guarda a senha antiga no volume. Troque com `ALTER USER` ou, se o banco estiver vazio, recrie o volume (`docker compose down` + `docker volume rm finah_pgdata`).

Antes de considerar uma tarefa pronta: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:acceptance`.

### Migrações em duas fases

Na publicação, o banco é migrado antes de o app novo subir, e voltar o app para a versão anterior não desfaz a migração. Por isso, **a versão anterior do app precisa funcionar com o banco novo**:

1. Primeiro, publique o código que deixou de usar a tabela, a coluna ou o tipo.
2. Só numa publicação seguinte, tire o item do banco.

Mudanças que quebram a versão anterior: apagar tabela, coluna ou tipo (`DROP`), renomear (`RENAME`), mudar o tipo de uma coluna, `SET NOT NULL`, coluna nova `NOT NULL` ou `PRIMARY KEY` sem `DEFAULT` (a versão anterior não preenche; `DEFAULT NULL` e `DEFAULT (NULL)` não contam, `DEFAULT (0)` conta), `TRUNCATE` e `DELETE`. Criar tabela ou coluna que aceita NULL ou tem `DEFAULT` (ou que o banco preenche: `serial`, identidade, gerada), `DROP INDEX`, `DROP CONSTRAINT` e `DROP NOT NULL` não quebram.

O CI roda `pnpm check:migrations` em todo PR (localmente, a base padrão é `origin/dev`). A comparação é com o ponto em que a branch saiu da base (`git merge-base`), então uma branch atrás da `dev` não acusa as migrações novas da `dev`; sem esse ponto (histórico raso demais), a verificação falha com mensagem, nunca passa calada. Ele olha só as migrações novas do PR e falha se uma delas tiver um desses comandos, ou se uma migração que já existe na base for editada ou apagada. Quando a primeira fase já está publicada, a migração da segunda fase leva, numa linha só dela, a marca de aprovação com a issue que a autorizou:

```sql
-- destrutiva-aprovada: EDU-NN
DROP TABLE "tabela_antiga";
```

A marca só vale na migração nova do PR; acrescentá-la a uma migração que já existe conta como edição e o CI falha.

Testes de navegador (Playwright, tela de celular): `docker compose up -d db` e depois `pnpm test:e2e`. Eles usam um banco à parte (`finah_e2e`), recriado a cada execução, e nunca tocam nos seus dados. Na primeira vez: `pnpm exec playwright install chromium`.

## Usando o app

- **Lançar** (botão **+**): despesa ou receita à vista na conta, com categoria, meio de pagamento e de quem é (casal ou uma pessoa). Datas anteriores ao início do controle são recusadas.
- **Despesa a pagar, vencida e paga**: ao lançar uma despesa, a chave **Já paguei** fica desligada: a conta nasce **a pagar** no dia do vencimento que você informar e aparece como **Vencida** se a data já passou. Ela só sai do saldo quando você toca em **Paguei** (na Home ou no lançamento) e informa o valor e a data reais. Ligue **Já paguei** para uma compra que já saiu da conta (mercado no Pix). Lançou como paga por engano? Abra o lançamento e toque em **Marcar como a pagar**. Receitas continuam entrando como recebidas.
- **Sem saldo para pagar (aporte)**: se a conta não tem saldo na data do pagamento, o app mostra quanto falta e pede um **aporte**: o valor (pelo menos o que falta) e **de onde veio** (ex.: "poupança", "empréstimo da mãe"). Ele entra no saldo como o lançamento "Aporte · nome da conta", com a sua observação, **fora das receitas do mês**. Vale ao dar baixa, ao lançar uma despesa já paga, ao pagar fatura e ao pagar parcelas de empréstimo.
- **Pagar a conta com o cartão de benefícios**: na baixa ("Paguei"), em **Pagar com**, escolha uma carteira (por exemplo, Multibenefícios para internet e energia). O valor inteiro sai da carteira, o saldo da conta não muda e a conta passa a aparecer no histórico do cartão, não no extrato da conta. Se a carteira não tiver saldo para a conta toda, o app avisa e você paga com a conta. Para desfazer, exclua o gasto no histórico do cartão e lance a conta de novo.
- **Pagar antes do vencimento (pagamento antecipado)**: se a conta vence num mês e você paga em um mês anterior (ex.: vence 01/11 e você paga em 30/10), dê a baixa normalmente com a data e o valor que pagou. O app cria o **pagamento** no dia em que você pagou (sai do saldo e conta nos gastos daquele mês) e deixa a conta original em novembro marcada como **"Pago antes"**, sem somar. Os dois se abrem um pelo outro. Se você pagou menos que o previsto, a diferença aparece como **desconto** no detalhe do pagamento (se pagou mais, como **acréscimo**); não existe rotativo. Errou? Abra o pagamento e use **Estornar pagamento**: ele sai do saldo e a conta volta a ficar "a pagar" no vencimento. Pagar dentro do mesmo mês do vencimento continua sendo uma baixa simples.
- **Lançamento futuro (agendado)**: lance a receita ou a despesa com a data que ela vai acontecer. Se a data é depois de hoje, o app avisa e deixa **agendado**: não entra no Saldo atual, aparece em "a receber"/"a pagar", entra na previsão do mês e na projeção, e **entra no saldo sozinho no dia**. Com a data de hoje ou de dias passados, vale na hora.
- **Lançamentos**: extrato do mês com entradas, saídas, a pagar e a receber, e filtros por tipo, situação, categoria, meio, quem lançou e de quem é. Toque num lançamento para editar ou excluir. Nada é apagado de verdade: fica no histórico de auditoria.
- **Fixos e recorrentes** (atalho em Lançamentos): contas que se repetem todo mês, como aluguel (fixo) ou luz (recorrente, valor estimado), e receitas previstas, como o salário. O app cria cada mês como **pendente** no dia do vencimento (o dia 31 vira o último dia do mês). "Alterar a partir de" serve para reajustes; "Encerrar" para quando a conta acaba.
- **Categorias** (menu **Categorias**, no "Mais" do celular ou na barra lateral): duas abas, **Categorias** e **Subcategorias**, cada uma com a sua lista e o botão **Nova**. Crie categorias (despesa ou receita), renomeie, ajuste os **apelidos** que a importação usa para reconhecer a categoria (ex.: "luz, energia, água") e arquive as que não usa mais. Toda subcategoria fica dentro de uma categoria (ex.: Hortifruti dentro de Mercado); a categoria não precisa ter subcategorias. Ao abrir uma categoria, as subcategorias dela aparecem listadas: o **+ Nova** cria uma já dentro dela e a lixeira remove (arquiva) uma subcategoria. Arquivar não apaga nada: a categoria some das listas de escolha, mas os lançamentos antigos e os relatórios continuam com ela, e você pode restaurá-la quando quiser. A tela mostra quantos lançamentos usam cada categoria. "A classificar" e "Outras receitas" não podem ser renomeadas nem arquivadas, porque as importações usam como reserva.
- **Home**: saldo atual; **caixa do mês** (o que entrou, saiu, falta receber e falta pagar, e o saldo previsto para o fim do mês); pendentes; **gasto do mês** em Mensal (o que sai da conta no mês, com as faturas que vencem nele) e Bruto (o que foi comprado no mês), com a economia das antecipações; cartões; últimos lançamentos. Os números são os mesmos dos relatórios.
- **Relatórios**: o total do mês em **Mensal** ou **Bruto** (alterne no topo) com a diferença para o mês anterior e a média dos meses anteriores; a rosca e o ranking por categoria, cada uma com a seta de quanto subiu ou desceu em relação ao mês anterior; filtros de de quem é, quem lançou, cartão e meio de pagamento; e a evolução dos últimos 12 meses (Mensal × Bruto, com tabela; a linha começa no primeiro mês com lançamentos). **Projeção** (atalho em Relatórios): resultado e saldo estimado dos próximos meses, com receitas e contas cadastradas, faturas já agendadas e assinaturas; avance de 3 em 3 meses (até 3 anos).
- **Dar baixa**: na Home, em "Pendentes", toque em **Paguei** ou **Recebi** e confirme a data e o valor real (2 toques). Errou? Abra o lançamento e use **Estornar baixa**: ele volta a pendente com o valor estimado.
- **Corrigir o valor de uma compra no cartão**: em Editar, na tela da compra. Só enquanto nenhuma parcela tiver caído em fatura fechada e não houver antecipação ou estorno; depois disso, o valor fica travado.
- **Encerrar ou excluir um fixo**: na tela do fixo, **Encerrar** para de gerar contas depois do mês que você escolher (o histórico fica). **Excluir** apaga o fixo e as contas dele ainda não pagas; as já pagas continuam no extrato e o saldo não muda.
- **Digitar valores**: os campos de valor têm máscara de banco: digite só os números e os centavos entram primeiro (1 → 0,01; 1234 → 12,34; 123456 → 1.234,56), sem precisar da vírgula. Apagar tira o último dígito.
- **Início (dashboard)**: o saldo em destaque com a previsão do fim do mês e o que entrou e saiu; as pendências com o total a pagar e a receber (com **Paguei/Recebi** em 2 toques); os gastos do mês (Mensal e Bruto, pizza por categoria e as saídas dos últimos 6 meses com a média); cartões, benefícios e empréstimos em listas compactas; e os últimos lançamentos. No computador fica em duas colunas: o mês à esquerda, os compromissos à direita. Tudo segue o mês do seletor no topo: ao voltar um mês, os números, os gastos e as faturas são os daquele mês.
- **Mês nos cartões**: em Cartões, cada cartão mostra a fatura do mês escolhido; se ele não tem fatura nesse mês, aparece zerado com a mensagem "Nenhuma fatura lançada para esse mês neste cartão". No mês atual, o destaque é a fatura aberta e a do mês aparece logo abaixo.
- **Tema claro/escuro**: o padrão é escuro. Use o botão de sol/lua no cabeçalho, ou Ajustes → Aparência (Escuro, Claro ou Sistema). Vale só para o aparelho em que você escolheu.
- **Conferir saldo** (Home → Conferir): informe o saldo que o banco mostra numa data. Se não bater, o app mostra a diferença e, se você quiser, lança um ajuste exato.
- **Importar o extrato da conta (OFX)** (Lançamentos → ícone de importar): no app do Nubank, Conta → Extrato → Exportar → período → OFX. Na revisão, cada linha aparece como **Despesa**, **Receita**, **Transferência** (aplicação/resgate RDB, caixinha e Pix entre as contas do casal: mexem no saldo, mas não contam como gasto nem receita) ou **Pagamento de fatura** (escolha a fatura; serve também para o Pix à titular do adicional). O que já está no app é sugerido com **É esse**; se for uma conta pendente (ex.: aluguel), ela recebe a baixa com a data e o valor do extrato. No alto, o app compara o saldo do app com o do arquivo na data final.
- **Importar meses anteriores ao início do controle**: exporte o extrato do mês antigo (ex.: setembro) e envie em Lançamentos → Importar. Em vez de recusar, o app mostra o que vai mudar: o início do controle recua (ex.: de 01/10 para 01/09) e o saldo inicial dessa data é calculado do próprio arquivo, e confere com o saldo inicial atual. Se bater, é só confirmar. Se não bater (arquivo incompleto ou saldo inicial errado), o app bloqueia e mostra a diferença. Dá para repetir para meses ainda mais antigos, sempre do mais recente para o mais antigo. **Para a fatura do cartão desse mês**: importe antes o extrato da conta do período (ele recua o início sozinho); depois importe a fatura e, no extrato, toque em **Atualizar sugestões** para a linha "Pagamento de fatura" achar o pagamento.
- **CSV em vez de OFX**: o Nubank também exporta CSV. Serve nas mesmas telas. No CSV da fatura, informe o **mês da fatura** (o mês do vencimento). O CSV do extrato não traz o saldo do banco, então o app não consegue conferir o saldo no fim (e, ao recuar o início, avisa que não dá para conferir).
- **Na revisão da importação**: **Trocar** por outro lançamento (lista os de mesmo valor ainda sem par), **ignorar em lote** (marque as linhas e toque em "Ignorar as marcadas"; no cartão adicional, "Ignorar todas menos as marcadas" deixa só as compras do casal) e **Atualizar sugestões**.
- **Saldo inicial** (Ajustes → Conta principal): corrige o saldo de abertura e a data de início do controle, se o valor do começo estiver errado. Fica registrado no histórico; a data não pode passar de um lançamento já existente.

### Cartões

- **Cadastrar** (Cartões → **+ Cartão**): informe o dia de vencimento; o fechamento é sugerido como 7 dias antes (padrão do Nubank) e pode ser ajustado. Para o adicional da sua mãe, marque **Cartão adicional**, informe a titular e deixe o limite em branco (o app mostra só o comprometido).
- **Empréstimo** (Lançamentos → ícone de banco, ou Fixos → Empréstimos): informe o **valor que recebeu**, o **total a pagar já com juros**, o número de parcelas e o vencimento da 1ª. O dinheiro entra no saldo da conta (sem contar como receita) e o app divide o total em parcelas mensais, que viram contas a pagar nos meses certos e entram na projeção. Em **Pagar parcelas** escolha uma ou várias (por exemplo, as últimas), informe **quanto pagou** e **quando**: o app mostra o desconto (soma das parcelas − o que você pagou) ou o acréscimo, e a parcela passa a contar como saída no mês do pagamento. A tela do empréstimo mostra o que falta, o que já foi pago, a economia e quantos dias cada parcela foi adiantada ou atrasada. Também dá para usar "Paguei" nas parcelas em Lançamentos. Errou antes de pagar qualquer parcela? Exclua o empréstimo. Depois do primeiro pagamento, só desfazendo o pagamento da parcela.
- **Cards da Home como atalhos**: toque em **Entrou**, **Saiu**, **A receber** ou **A pagar** para ver os itens que formam aquele valor no mês escolhido (a soma da lista é igual ao número do card). Em **A pagar**, cada fatura que vence no mês é uma linha só, com o que falta pagar, e tocar nela abre a fatura detalhada. Nos meses seguintes, os fixos e recorrentes aparecem como "Previstos" (tocar leva ao fixo) e já entram em A pagar / A receber.
- **Cartão de benefícios** (multibenefícios, vale-refeição): em Cartões → **+ Benefício**. Informe o nome, quando o crédito cai (último dia útil, ou um dia fixo) e as **carteiras**: para cada uma, o crédito mensal (ex.: 1.000,00 e 500,00) e o saldo que ela tem hoje. Todo mês o app credita sozinho, como receita, e o saldo de cada carteira aparece no cartão e na Home. O dinheiro não passa pela conta: **o Saldo atual não muda**, mas os gastos entram nos relatórios (filtro "Cartão de benefícios"). Para gastar: botão **+** → aba **Benefício** (escolhe a carteira; sem saldo suficiente o app não deixa). Errou um gasto? Exclua no histórico do cartão e lance de novo. **Encerrar** (no cartão): escolha o último mês com crédito; depois dele o app não credita mais, e o histórico e o saldo que sobrar continuam (dá para gastar o resto). Mudar o valor mensal (Editar) vale só para os próximos créditos. O app não conhece feriados: se o crédito real cair em outro dia, o saldo só difere por alguns dias.
- **Compra no cartão**: botão **+** → aba **Cartão** → valor total e número de parcelas (a prévia mostra as parcelas; o resto dos centavos vai na 1ª). A compra cai na fatura certa pela data (comprou no dia do fechamento ou depois → próxima fatura) e compromete o limite inteiro na hora.
- **Fatura**: no cartão, toque na fatura para ver os itens (separados por dia, com o total de cada dia), **Pagar fatura** (sugere o que falta; pode pagar só uma parte, e o resto fica na fatura) e desfazer um pagamento. Se o banco mudar o fechamento, edite as datas: as compras afetadas mudam de fatura sozinhas e o app avisa quais foram.
- **Antecipar parcelas** (na tela da compra): escolha as parcelas (padrão: a última), informe quanto o banco cobrou (o desconto aparece como economia) e se entrou **na fatura** ou foi **pago avulso** pela conta.
- **Estorno**: **crédito, parcelas continuam** (estorno parcial) ou **cancelar a compra toda** (as parcelas que ainda não vieram somem; o que já foi cobrado volta como um crédito). O Gasto Bruto abate o estorno no mês em que ele aconteceu.
- **Excluir compra**: só enquanto nada foi cobrado (nenhuma fatura fechou, sem antecipação nem estorno); depois disso, use o estorno.
- **Registrar parcelamento antigo** (na tela do cartão): para compras parceladas de antes de usar o Finah. Informe o total, a parcela atual (ex.: 9 de 10) e a fatura em que ela cai; só as restantes entram no limite.
- **Importar a fatura (OFX)** (no cartão → **Importar fatura (OFX)**): no app do Nubank, exporte a fatura em OFX e envie o arquivo. O Finah compara cada linha com o que já está lançado e abre a revisão: **É esse** para conciliar, **Criar lançamento** para o que é novo, **Ignorar** para o resto, ou os botões **Aceitar as sugestões** e **Criar as novas** de uma vez. Parcelas de compras antigas viram parcelamento antigo; a "Parcela 1/N" pede o total da compra (confira no app do banco). Os pagamentos saem da conta principal. No alto, o app mostra "a pagar no app × no arquivo" para conferir centavo a centavo. Pode reimportar a fatura aberta durante o mês: só as linhas novas entram, e o mesmo arquivo não entra duas vezes.
- **Assinaturas no cartão**: em Fixos, escolha **Cartão de crédito** como meio. No dia da cobrança vira uma compra à vista na fatura certa.

- Destaques: **Atrasado**, **Vence hoje**, **Vence em até 3 dias**.

## Produção (VPS)

1. DNS do domínio apontando para a VPS; portas 80 e 443 liberadas.
2. `cp .env.example .env` e preencha **tudo**, incluindo `DOMAIN`, `AUTH_SECRET` (`openssl rand -base64 33`) e senhas fortes só com letras e números em `POSTGRES_PASSWORD`, `FINAH_APP_DB_PASSWORD` e `FINAH_PROVISIONER_DB_PASSWORD` (distintas entre si).
3. Suba a stack:
   ```bash
   docker compose --profile vps up -d --build
   ```
4. Usuários: uma produção nova sobe **sem usuários**; o titular de cada Família entra por convite (veja "Convidar o titular de uma Família"). O seed não vai para a produção e a cópia do banco local (`scripts/sync-db-to-vps.sh`) **não serve mais**: as contas e o login ficam no banco central (`finah_central`), que ela não leva. Para refazer uma produção que já existia, recupere **os dois bancos da mesma data**, o da Família e o central.
5. Com as contas no central, acesse `https://<DOMAIN>` e entre com cada usuário. O 2FA restaurado só vale com o mesmo `AUTH_SECRET` da época do backup; se for outro, zere o 2FA de cada um (comando em "Segurança") e cada um cadastra o autenticador de novo no 1º login.

O seed (`pnpm db:seed`) é só para desenvolvimento e testes: ele fica fora da imagem de produção e só roda com `NODE_ENV=development` ou `NODE_ENV=test` (qualquer outro valor, inclusive vazio, é recusado). O `pnpm db:seed` usa `development` por padrão (`scripts/seed-dev.env`); um `NODE_ENV` do ambiente ou do `.env` vence esse padrão.

O serviço `migrate` garante os papéis do banco (`dist/roles.mjs` com o superusuário) e, antes de tocar no banco da Família, prepara o banco central `finah_central` (`dist/central.mjs`, EDU-80): tira o CONNECT de PUBLIC nos bancos `postgres` e `template1`, cria o central se faltar, aplica `drizzle-central/` como `finah_provisioner` e reaplica as permissões dele. Só então aplica as migrações da Família como `finah_provisioner`, reaplica as permissões e passa às Famílias do central (EDU-210: se o central recusar, o banco da Família fica como estava). O `app` já usa o central para login, sessão e 2FA (`CENTRAL_DATABASE_URL` como `finah_app`); se o preparo do central falhar (inclusive a trava que recusa aplicar a migração `0003` quando há linhas em `users` e o central ainda está sem contas), o `migrate` falha e a versão nova não entra.

**Ordem da publicação** (`scripts/publicar.sh`): build, banco no ar, `migrate` com a versão anterior ainda atendendo e, só se ele sair com `0`, a troca de `app` e `worker`. Se o banco não for atualizado, a versão nova não entra. Num servidor que já está no ar, **nunca** publique com `docker compose up -d --build` puro: ele recria `app` e `worker` antes de esperar o `migrate`. A saída do `migrate` fica só no servidor, em `~/finah-migrate.log`.

`app` e `worker` conectam como `finah_app` (sem superusuário nem `FINAH_PROVISIONER_DB_PASSWORD` no ambiente); o superusuário fica restrito a `db`, `migrate` e `backup`. O workflow `deploy.yml` (travas em `scripts/deploy-guard.sh`) para antes do backup e de qualquer alteração se: o ramo não gera o `dist/roles.mjs`; faltar `POSTGRES_PASSWORD`, `FINAH_APP_DB_PASSWORD` ou `FINAH_PROVISIONER_DB_PASSWORD` no `.env` da VPS; `FINAH_APP_DB_PASSWORD` ou `FINAH_PROVISIONER_DB_PASSWORD` não forem só letras e números com pelo menos 32 caracteres; ou as 3 senhas não forem diferentes entre si. O log do Actions é público: ele diz só passou ou falhou e o nome da variável, nunca o valor nem o tamanho.

A cópia das contas de `users` para o banco central (`backfill`, EDU-81) fica num perfil próprio do Compose (`profiles: [backfill]`) e nunca roda no `up` nem no `migrate`. Só rodar em produção depois de o backup do central estar ativo (EDU-88) e na mesma janela do deploy que liga o login pelo central (EDU-82), sem ninguém trocar senha nem 2FA no intervalo:

**Na produção** (`/opt/finah`):

```bash
docker compose --profile backfill run --rm backfill
docker compose --profile backfill run --rm backfill --conferir
```

**Na dev** (`/opt/finah-dev`) o projeto Compose é `finah-dev`, não `finah`. O `docker-compose.yml` fixa `name: finah`; sem `-p`, o comando age no projeto errado. Escreva `-p finah-dev` em **todo** comando desta seção (a cópia, o `--conferir` e os dois com `--titular`) e use a imagem da dev, `FINAH_IMAGE=finah-dev:local` (sem isso o Compose procura `finah:local`):

```bash
FINAH_IMAGE=finah-dev:local docker compose -p finah-dev --profile backfill run --rm backfill --conferir --titular "$TITULAR"
```

O exemplo usa `--titular "$TITULAR"` porque o banco da dev nasceu do seed (datas empatadas, veja abaixo); rode antes o `read -r TITULAR` do bloco mais adiante. Na dev, a cópia também só roda com ordem escrita do CEO no dia. O `--conferir` não grava nada.

O `--conferir` compara o conteúdo das colunas de login e mostra `IGUAL` ou `DIFERENTE`, contagens e papéis (só primeiro nome). A cópia também mostra `IGUAL` ou `DIFERENTE`, e os dois comandos saem com código 1 quando dá `DIFERENTE`. **Se der `DIFERENTE`, não publique a EDU-82.** Depois que a migração da EDU-82 grava a marca `backfill_closed` em `central_meta`, novas execuções do `backfill` recusam sem gravar nada.

**Dois usuários com a mesma data de criação (EDU-148).** A cópia define o titular pelo usuário mais antigo. Se as datas empatam (é o caso do banco criado pelo seed), ela não escolhe sozinha: a cópia recusa sem gravar conta nenhuma e o `--conferir` dá `DIFERENTE` e avisa que falta o `--titular`. Informe o titular **nos dois comandos**. Primeiro rode só esta linha, digite o e-mail do titular e tecle Enter (assim ele não fica no histórico do terminal):

```bash
read -r TITULAR
```

Depois, no mesmo terminal. Os dois comandos abaixo estão na forma da produção; na dev, use `FINAH_IMAGE=finah-dev:local` e `-p finah-dev`, como explicado acima. Em qualquer servidor, a cópia só roda com ordem escrita do CEO no dia:

```bash
docker compose --profile backfill run --rm backfill --titular "$TITULAR"
docker compose --profile backfill run --rm backfill --conferir --titular "$TITULAR"
```

Maiúsculas no e-mail não fazem diferença, e nenhuma mensagem repete o valor informado. Sem empate o argumento é opcional e só vale o e-mail do usuário mais antigo; qualquer outro é recusado.

**Antes de publicar a EDU-82, leia na saída do `--conferir` o nome ao lado de `titular` e confirme que é a pessoa certa.** Se não for, pare: rodar a cópia de novo com outro `--titular` não corrige, porque ela nunca altera um vínculo que já existe. Até a EDU-82 o login continua em `users`, então parar aqui não derruba nada. Quem corrige o titular errado é o time, à mão, antes da EDU-82. O que fazer depois da correção depende das datas de criação:

- **Datas empatadas:** `$TITULAR` ainda guarda o e-mail errado. Repita o `read -r TITULAR` com o e-mail certo, rode só o `--conferir --titular "$TITULAR"` e leia os papéis outra vez.
- **Datas diferentes:** se o titular certo não é o usuário mais antigo, o `--conferir` nunca dá `IGUAL`, com ou sem `--titular`. Não publique a EDU-82 e chame o time.

**Janela de publicação e tentativa única.** A primeira coisa que o job de publicar faz, antes de falar com o servidor, é conferir quando e como a run chegou ali. Vale o horário em que a run chega a esse job, depois da CI, e não o do merge. A publicação é recusada:

- das 21h15 até antes das 03h30 (horário de Brasília);
- numa run repetida (**Re-run** no GitHub), mesmo que só a CI tenha falhado: só vale a primeira tentativa;
- num push cujo commit tem mais de 4 horas quando chega a vez de publicar, ou sem data válida;
- num disparo manual sem o SHA completo do topo da `main`, ou fora da branch `main`.

Na dev, o job **Data do commit (só informa)** do Deploy dev passa a data de cada push pela mesma regra e mostra o valor recebido. Ele não segura a publicação na dev: run verde não é prova, vale a linha `Data do commit aceita.` no log. Se ele ficar vermelho, a publicação na dev continua; leia o motivo no log e avise o time antes da próxima publicação em produção.

**Publicação recusada:** nada foi alterado no servidor. Não use **Re-run** e não repita run de Deploy antiga: peça ordem nova e use o disparo manual, em **Actions → Deploy → Run workflow**: escolha a `main` e digite o SHA completo do topo dela. Entre 21h15 e 03h30, só com a opção de urgência marcada. Quem dispara acompanha a run até o fim.

Limites conhecidos:

- o disparo manual não tem limite de idade: se ficar na fila, publica quando chegar a vez (de 21h15 a 03h30, só com urgência);
- um merge feito a partir das 23h30 que só chegue à publicação depois das 03h30, ainda com até 4 horas, publica.

**Volta automática completa.** Antes de enviar o código, o deploy guarda, no próprio servidor, uma cópia fiel do `docker-compose.yml` que está no ar, com o hash conferido, numa **pasta de estado fora de `/opt/finah`** (o `rsync --delete` não alcança) e só do usuário de deploy (modo 700). Se o deploy falhar depois do envio, a volta devolve **a imagem anterior e o Compose guardado juntos**, ou não muda nada (cópia ausente, hash diferente ou imagem anterior ausente = falha fechada). Ela só sobe serviços se eles chegaram a ser trocados (marca `troca-iniciada` na pasta de estado); falha no build, no banco ou no `migrate` repõe só a etiqueta e o Compose, sem tocar nos contêineres. Depois do primeiro deploy bom da fase 0 o deploy grava ali a **marca da fase 0**; com a marca, a volta **recusa** (e deixa tudo como está) qualquer Compose guardado em que `app` e `worker` não entrem como `finah_app`: o superusuário nunca volta para eles. Só na 1ª publicação da fase 0 (sem marca) a volta pode devolver o Compose antigo; ela **trava os próximos deploys antes de mexer** (a trava vale mesmo se a subida falhar), termina **vermelha** e registra o fato, até o Eduardo conferir o servidor e liberar (publicação nova, por **Run workflow**, só com ele presente). Nenhuma automação apaga a marca nem a trava. A conferência do Compose usa `python3` no servidor.

**Publicação em andamento.** Antes de enviar o código o deploy grava o arquivo `publicacao-pendente` na pasta de estado; ele só some com deploy bom ou volta que subiu. Se sobrar (job cancelado, SSH caído, volta que falhou ou foi recusada), o próximo deploy é recusado, porque o Compose no servidor pode nunca ter subido.

**Liberar um deploy recusado:** nunca apagar o arquivo sem conferir antes. Passo a passo em [Liberar um deploy recusado](#liberar-um-deploy-recusado-só-o-eduardo).

**Pasta de estado (uma vez, à mão, antes da 1ª publicação da fase 0).** Pasta padrão `/var/lib/finah-deploy` (a variável do repositório `DEPLOY_STATE_DIR` troca o caminho): criada como root, com dono o usuário de deploy e modo 700. Sem a pasta, ou com outro dono/modo, o deploy é recusado antes de mexer em qualquer coisa; pasta ausente nunca vale como 1ª publicação. Comandos exatos: ver o passo a passo entregue ao Eduardo.
Os logs de todos os containers têm rotação (`x-logging` no Compose: até 5 arquivos de 10 MB por container); vale a partir do próximo `up`, que recria os containers.
Para conferir tudo de uma vez numa **máquina descartável** com Docker: `SMOKE_MAQUINA_DESCARTAVEL=sim-pode-apagar bash scripts/compose-smoke.sh` (sobe do zero, faz seed, testa os dois logins, o PWA, o worker e um backup/restore, e derruba tudo no final). No GitHub Actions ele roda sem a variável; fora dele, recusa sem essa confirmação (`CI=true` não basta). **A confirmação só vale em máquina descartável, sem dados e com `.env` de teste**, nunca em servidor nem com o Docker apontado para outra máquina: no fim o script apaga contêineres e volumes do projeto `finah-smoke`, deixa `./backups/smoke` e `./backups/smoke-rclone` no disco e troca a imagem `finah-backup:local`.

### Liberar um deploy recusado (só o Eduardo)

O deploy se recusa a rodar quando sobra um destes arquivos na pasta de estado (`/var/lib/finah-deploy`). Os dois podem existir juntos.

| Arquivo               | O que quer dizer                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| `publicacao-pendente` | A última publicação não terminou. O que está no servidor pode nunca ter funcionado.                            |
| `rollback-travado`    | A volta (automática ou a do passo 3) devolveu o Compose de antes da fase 0. Os próximos deploys estão parados. |

**O arquivo `fase0-aplicada` nunca é apagado**, em nenhum caso.

Regras para não vazar senha:

- **Não** rode `docker compose config`, **não** rode `docker inspect` sem o `-f` escrito aqui e **não** abra o `.env`. Os três mostram senhas na tela.
- Nada que aparecer na tela vai para o Linear, o GitHub ou o chat. Para pedir ajuda, diga em que passo parou e o que veio diferente, com suas palavras.

Antes de começar, abra a aba **Actions** no GitHub e confirme que **nenhum "Deploy" está rodando**: durante uma publicação normal o `publicacao-pendente` existe e está certo.

**Passo 1. Olhar o que está no ar** (só leitura, pode repetir). No servidor, como root. Faça todos os passos **no mesmo terminal**: os blocos seguintes usam o `cd` e o `E=` daqui. Se fechar, rode de novo essas duas linhas.

```bash
cd /opt/finah
E=/var/lib/finah-deploy
ls "$E"
cat "$E/publicacao-pendente" 2>/dev/null   # hora (UTC) em que a publicação começou
docker compose ps -a
docker inspect -f '{{.Name}} {{.State.Status}} {{.State.Health.Status}} criado={{.Created}} imagem={{.Image}}' finah-app-1 finah-worker-1
echo "local    $(docker image inspect -f '{{.Id}}' finah:local)"
echo "previous $(docker image inspect -f '{{.Id}}' finah:previous)"
curl -fsS https://finahapp.com/api/health; echo
curl -fsS https://finahapp.com/login | grep -q Finah && echo LOGIN-OK
```

"No ar e saudável" quer dizer: `app` e `worker` com `running healthy`; o `docker compose ps -a` sem nenhum serviço parado, reiniciando ou `unhealthy` (só o `migrate` aparece parado, com `Exited (0)`, e isso é normal); o health respondendo `{"ok":true}`; e a última linha mostrando `LOGIN-OK`.

Se existir `publicacao-pendente`, siga o passo 2. Se existir **só** `rollback-travado`, vá direto para [a volta travada](#volta-travada-rollback-travado).

**Passo 2. Decidir pelo que está no ar, não pelo arquivo.** Compare a hora do `publicacao-pendente` com o `criado=` de `app` e `worker` (as duas em UTC):

| `app` e `worker`, os dois iguais                                                                                 | O que está no ar      | O que fazer                                              |
| ---------------------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------- |
| No ar e saudável, criados **depois** da hora do arquivo, `imagem=` igual à `local` e **diferente** da `previous` | A versão **nova**     | Manter o `docker-compose.yml`. Não mexer: vá ao passo 4. |
| No ar e saudável, criados **antes** da hora do arquivo, `imagem=` igual à `previous`                             | A versão **anterior** | Devolver a cópia: passo 3.                               |
| Qualquer outra coisa (um novo e outro velho, algo parado, imagem que não bate, contêiner que não existe)         | **Mistura** ou dúvida | **Pare. Não apague nada.** Chame o DevOps e o PM.        |

**Passo 3. Devolver a versão anterior** (só nesse caso). Compose e imagem voltam juntos, nunca um sem o outro.

3a. A cópia tem de estar intacta:

```bash
printf '%s  %s\n' "$(cat "$E/compose.previous.sha256")" "$E/compose.previous.yml" | sha256sum -c --strict --status - && echo BATE || echo NAO-BATE
```

`NAO-BATE` (arquivo alterado ou faltando): **pare** e chame o DevOps.

3b. Veja com que usuário a cópia entra no banco. Vale com e sem a marca:

```bash
grep -E '^  (app|worker):$|^      DATABASE_URL:' "$E/compose.previous.yml"
```

Aparecem só nomes de variáveis, sem senha. "As 2 linhas certas" quer dizer: uma linha `DATABASE_URL` debaixo de `app:` **e** outra debaixo de `worker:`, as duas começando com `postgres://finah_app:`. Veja no `ls "$E"` se existe `fase0-aplicada` e siga a tabela:

| O `grep` mostrou            | **Com** `fase0-aplicada`         | **Sem** `fase0-aplicada`       |
| --------------------------- | -------------------------------- | ------------------------------ |
| As 2 linhas certas          | Siga para o 3c                   | Siga para o 3c                 |
| Linha faltando ou diferente | **Não devolva**. Chame o DevOps. | Grave a trava e siga para o 3c |

Sem a marca, não aparecer nenhuma linha `DATABASE_URL` é o esperado: no Compose de antes da fase 0 o valor vem de um bloco comum, e `app` e `worker` entram no banco como superusuário (o usuário que manda em tudo). Nesse caso (sem a marca e sem as 2 linhas certas), grave a trava **antes do 3c**, como a volta automática faz:

```bash
date -u +%Y-%m-%dT%H:%M:%SZ > "$E/rollback-travado"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) volta-manual-superusuario-travada" >> "$E/historico.log"
```

3c. Devolver e subir. Os comandos vão ligados: se um falhar, os seguintes não rodam.

```bash
cp "$E/compose.previous.yml" /opt/finah/docker-compose.yml &&
  docker tag finah:previous finah:local &&
  docker compose up -d --no-build --no-deps --remove-orphans app worker backup &&
  echo VOLTA-OK || echo VOLTA-FALHOU
```

`VOLTA-FALHOU`: **não repita e não apague nada**, chame o DevOps. A volta pode ter ficado pela metade: se o `docker tag` falhar depois do `cp`, o Compose já voltou, mas a imagem não.

**Passo 4. Conferir e só então liberar.** Espere 2 minutos e repita o passo 1. Está certo se tudo estiver "no ar e saudável" (como no passo 1) e o `imagem=` de `app` e `worker` for igual à `local`. Se não estiver, não apague nada e chame o time.

Se você veio do passo 3, o 3c tem de ter dado `VOLTA-OK` e o comando abaixo tem de responder `IGUAL`. `DIFERENTE`: não apague nada.

```bash
cmp /opt/finah/docker-compose.yml "$E/compose.previous.yml" && echo IGUAL || echo DIFERENTE
```

Com tudo certo, libere:

```bash
rm "$E/publicacao-pendente"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) liberado-manual" >> "$E/historico.log"
```

Se também existir `rollback-travado`, continue abaixo.

#### Volta travada (`rollback-travado`)

O Compose anterior já foi devolvido (pela volta automática ou por você no passo 3), então **não há nada para copiar**. Só confira que é ele que está no ar (rode antes o passo 1):

```bash
cmp /opt/finah/docker-compose.yml "$E/compose.previous.yml" && echo IGUAL || echo DIFERENTE
```

Está certo se saiu `IGUAL`, `app` e `worker` estão no ar e saudáveis e as três imagens (`app`/`worker`, `local` e `previous`) são a mesma. `DIFERENTE` ou qualquer item faltando: **não apague** e chame o time.

Mesmo estando certo, o arquivo fica. Apague **só na hora da publicação nova, com o Eduardo presente** (por **Run workflow**):

```bash
rm "$E/rollback-travado"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) liberado-manual" >> "$E/historico.log"
```

### Produção atual: finahapp.com (Ubuntu 24.04 + nginx)

Em produção usamos **nginx no host** com Let's Encrypt (Certbot), e não o Caddy do perfil `vps`:

- Código em `/opt/finah` (enviado por `tar` via SSH; não há git na VPS) e `.env` só da VPS (segredos próprios, `chmod 600`, `AUTH_URL=https://finahapp.com`).
- `docker compose up -d --build` (sem o perfil `vps`): o app fica só em `127.0.0.1:3000` e o Postgres só em `127.0.0.1:5432`.
- nginx: `/etc/nginx/sites-available/finah` faz proxy de `finahapp.com` e `www.finahapp.com` para `127.0.0.1:3000` (`client_max_body_size 2m`). O HTTPS e o redirecionamento 80→443 vêm do `certbot --nginx`, e a renovação é automática (`certbot.timer`).
- Firewall (ufw): só 22, 80 e 443.

### Ambiente de dev (VPS de dev, via Tailscale)

O dev **não roda na VPS de produção**: roda numa **VPS própria de dev** (`finah-dev` na tailnet), isolada da produção, e é acessado só pela tailnet em **`https://finah-dev.<tailnet>.ts.net`** (quem não está no Tailscale não chega lá; não há porta do app aberta na internet). O HTTPS vem do próprio Tailscale (`tailscale serve --bg --https=443 http://127.0.0.1:3001`, que volta sozinho após reiniciar). Até 28/11/2026 o dev rodava no servidor local `servidor-local` (D91), que foi desligado. O domínio `dev.finahapp.com` não é mais usado: o DNS dele ainda aponta para a VPS, que não tem mais containers nem vhost para ele (por isso dá erro de TLS), então pode ser removido no provedor do domínio.

Na VPS de dev: código em `/opt/finah-dev` (checkout git da `dev`; dono: usuário `deploy`), projeto Compose `finah-dev` (`docker compose -p finah-dev ...`), **Postgres e volume próprios**, app em `127.0.0.1:3001`, imagem `finah-dev:local` e `.env` próprio (segredos diferentes e sem backup no Drive).

- **Deploy**: todo push na `dev` roda o CI e publica aqui (`deploy-dev.yml`) a partir de um runner da GitHub, que entra na tailnet como nó efêmero `tag:ci` (a ACL só libera a porta 22 deste servidor) e manda por SSH só o SHA do commit. A chave de deploy tem _forced command_: só roda `/usr/local/bin/finah-dev-deploy` (cópia de `scripts/deploy-dev-remote.sh`), que confere o SHA contra a `origin/dev`, faz checkout, build, espera os healthchecks e volta para a versão anterior se falhar. O deploy não faz backup antes: o que está na dev conta como dado real (veja **Dados**). Não há runner self-hosted (repo público). Configuração, segredos e remoção do runner antigo: [DEPLOY-DEV.md](DEPLOY-DEV.md).

- **Dados**: trate o que está na dev **como dados reais**, não como dados de teste. Ela começou com dados de teste (seed com usuários e senhas de teste, diferentes da produção), mas nome, e-mail e valores que estiverem lá não vão para chat, ata, log compartilhado, issue nem PR. Quem testa com dados **inventados** é o ensaio do Actions (o `compose-smoke.sh` do CI sobe um banco novo, faz seed e derruba tudo no fim); a dev não é isso. Nunca copie o banco de produção para cá.

  **Zerar a dev apaga o banco e o volume dela: só com ordem escrita do CEO no dia e cópia conferida antes**, feito pelo DevOps. O comando não fica neste guia, para ninguém rodar por engano. Quem não tem essa ordem não zera, não recria nem refaz o seed da dev. Na ordem do CEO, o seed roda com `bash scripts/seed-dev.sh finah-dev` em `/opt/finah-dev` (o servidor de dev só tem Docker, sem Node nem pnpm).

  O `seed-dev.sh` faz o build do estágio `build` do Dockerfile (o seed não vai na imagem final) e roda o seed com `NODE_ENV=development` em dois passos mínimos (nunca superusuário): primeiro registra a Família no `finah_central` como `finah_provisioner`, depois grava os usuários, categorias, conta principal e as contas/vínculos no `finah_central` como `finah_app`, com os `SEED_*` do `.env` de dev (o mesmo caminho do `compose-smoke.sh`). Ele só aceita o projeto `finah-dev` ou `finah-dev-<nome>` (lista permitida: `finah`, da produção, ensaios como `finah-ensaio-f0` e qualquer outro nome são recusados) e recusa também um `.env` com `NODE_ENV=production` e um projeto sem o app no ar. As senhas do `finah_app` e do `finah_provisioner` vão codificadas na URL do banco, então caracteres especiais não quebram a conexão. O login também pede 2FA: cada um cadastra um autenticador de dev no 1º login.

**Atualizar a produção** (na sua máquina, na raiz do projeto):

```bash
tar --exclude=./node_modules --exclude=./.next --exclude=./.next-e2e --exclude=./dist \
    --exclude=./test-results --exclude=./tmp --exclude=./backups --exclude=./.env \
    --exclude=./.env.bak --exclude=./docker/backup/rclone \
    -czf - . | ssh deploy@<ip-da-vps> 'tar -xzf - -C /opt/finah'
ssh deploy@<ip-da-vps> 'cd /opt/finah && docker image tag finah:local finah:previous && STATE_DIR=/var/lib/finah-deploy bash scripts/publicar.sh'
```

**Copiar os dados do banco local para a VPS** (`scripts/sync-db-to-vps.sh`): **não vale mais para uma VPS com o banco central**. O script copia só o banco da Família, e as contas ficam no `finah_central`: ninguém conseguiria entrar depois da cópia. Por isso ele recusa, sem alterar nada, quando a VPS já tem o `finah_central`, mesmo com `--force`. Para refazer uma produção, recupere os dois bancos da mesma data, o da Família e o central.

### Instalar no celular

Abra o endereço no Chrome (Android) ou Safari (iOS) → menu → **Adicionar à tela inicial**. Precisa de HTTPS (Caddy ou nginx + Certbot, conforme acima).

### NAS (futuro)

Mesmo Compose, sem o perfil `vps`: `APP_BIND=0.0.0.0` no `.env` e acesso pela rede local ou Tailscale.
Para usar a imagem publicada pelo workflow `Imagem` (amd64 + arm64): `FINAH_IMAGE=ghcr.io/<dono>/<repo>:<tag>` e `docker compose up -d --no-build`.

### Convidar o titular de uma Família

Só o responsável pela instalação roda, no servidor e com a stack no ar (na dev, com `-p finah-dev`):

```bash
docker compose exec provisioner node dist/convite.mjs criar https://<DOMAIN>
docker compose exec provisioner node dist/convite.mjs listar
docker compose exec provisioner node dist/convite.mjs revogar <id>
```

- O link serve **uma vez**, vale **72 horas** e aparece **só na hora de criar**. Mande só para a pessoa convidada; se perder, revogue e crie outro.
- São no máximo **10 Famílias**. Convite aberto e cadastro em andamento também ocupam vaga; revogado ou vencido, não.
- `listar` mostra o id, as datas e a situação de cada convite, sem o link nem dados da pessoa. `revogar` só vale para convite ainda não usado.
- Se `criar` falhar no meio, rode `listar` antes de repetir: se um convite novo apareceu, revogue, porque o link dele se perdeu.

## Segurança

- **Login**: senha + **código do app autenticador** (Google Authenticator, 1Password, Authy…). No 1º login o app mostra um QR code para cadastrar o autenticador e **10 códigos de recuperação**: guarde-os no gerenciador de senhas. Cada código de recuperação entra uma vez só, no lugar do código do app.
- **Ajustes → Segurança**: trocar a senha (pelo menos 12 caracteres; derruba todas as sessões), gerar novos códigos de recuperação, trocar de app autenticador (celular novo) e **sair de todos os aparelhos** (celular perdido).
- **Perdi o celular**: entre com um código de recuperação e use "Trocar de app autenticador" em Ajustes. **Perdi o celular e os códigos**: na VPS, zere o 2FA da pessoa no banco central (`finah_central`) e ela cadastra de novo no próximo login:
  `docker compose exec backup psql -d finah_central -c "with u as (update accounts set totp_secret = null, totp_pending_secret = null, totp_enabled_at = null, totp_last_step = null, recovery_code_hashes = '{}', pending_recovery_code_hashes = '{}', session_version = session_version + 1 where email = 'email@da.pessoa' returning id) insert into account_audit (account_id, action, after) select id, 'UPDATE', '{\"mfa\":\"reset_by_operator\"}'::jsonb from u"`
  O comando também registra o evento na auditoria da conta. A resposta certa é `INSERT 0 1`; `INSERT 0 0` quer dizer que o e-mail não existe e nada mudou.
- **Ajustes pede novos códigos de recuperação**: gere os novos em "Novos códigos de recuperação" e guarde-os no lugar dos antigos. Os antigos continuam valendo até você gerar os novos.
- **AUTH_SECRET**: assina as sessões, cifra os segredos do 2FA e protege os códigos de recuperação. Trocar ou perder o AUTH_SECRET derruba todas as sessões **e** invalida os autenticadores **e** os códigos de recuperação: nesse caso o código de recuperação não serve de saída. Rode o comando acima para os dois e cadastrem de novo.
- **Restaurar backup**: o 2FA e os códigos de recuperação do backup só valem com o mesmo AUTH_SECRET da época do backup. Com outro AUTH_SECRET, rode o comando acima para os dois.
- **Voltar o app para uma versão anterior a esta mudança**: ela não reconhece os códigos de recuperação gerados depois. O app autenticador continua valendo; quem precisar gera códigos novos em Ajustes depois da volta.
- **O que protege o app**: CSP com nonce (nenhum script de fora roda), cabeçalhos de segurança, HSTS, limite de tentativas de login (no nginx e no app, por email e por IP), sessões que caem quando a senha muda, nada de dado sensível em log.
- **VPS**: SSH só com chave (login por senha desligado; root só com a chave), fail2ban (bane IP que erra o SSH; reincidente fica 1 semana), atualizações de segurança automáticas (`unattended-upgrades`; reinicie quando `/var/run/reboot-required` existir), ufw só com 22/80/443, banco e app só em `127.0.0.1`, nginx sem versão no cabeçalho e quem acessa pelo IP é recusado. Ver banidos: `fail2ban-client status sshd`.
- **Chaves que só você tem**: a chave SSH do seu PC (`~/.ssh/id_ed25519`), a **chave privada dos backups** (age) e os códigos de recuperação. Guarde as três no gerenciador de senhas e numa cópia offline.

## Backup

Rodar `backup.sh` à mão, em qualquer passo desta seção, só com ordem escrita do CEO: é um backup de verdade, grava, limpa cópias antigas e envia. Em servidor, `restore.sh` e `ensaio.sh` à mão também só com ordem escrita do CEO no dia: os dois copiam dados reais para outro banco e usam disco e processador. O `ensaio.sh` apaga esse banco no fim. O `restore.sh` não apaga: o banco fica no servidor até alguém remover, e um banco que já exista com o nome do destino é substituído.

Cada execução grava o resultado em `/ops-status/backup/backup-status.json` (volume `ops_status`), que o app expõe em `GET /api/health/ops` para a monitoria. Alertas de backup falho, worker parado e app fora do ar: [MONITORAMENTO.md](MONITORAMENTO.md).

O serviço `backup` roda `pg_dump` todo dia às 03:00 (America/Sao_Paulo), um banco por vez, em pastas separadas: `./backups/central/daily` para o banco central (`finah_central`, quando existir) e `./backups/households/<household_id>/daily` para cada Família registrada em `households` (ativas e bloqueadas). Aos domingos, cria cópia semanal em `weekly/` dentro de cada pasta e mantém 14 diários + 8 semanais por pasta (ajustável no `.env`), removendo arquivos antigos só depois de validar o dump novo. Se a cópia de um banco falhar, os outros são copiados e enviados do mesmo jeito, as cópias anteriores do que falhou ficam intactas e o backup termina com erro. Backups anteriores do banco único em `./backups/daily` e `./backups/weekly` permanecem intactos.
Cópia off-site opcional: coloque um `rclone.conf` em `docker/backup/rclone/` e defina `RCLONE_REMOTE` (ex.: `b2:finah-backups`). O remoto espelha a mesma estrutura (`central/` e `households/<household_id>/`) usando `rclone copy` (nunca `sync` nem `purge`): um disco local vazio nunca apaga o que já está na nuvem. Após o envio bem-sucedido de cada pasta, a retenção remota (só daquela pasta) remove `.dump.age` mais velhos que `REMOTE_RETENTION_DAYS` (padrão: 60 dias, piso mínimo de 14 dias) com `--drive-use-trash=false`, protegendo sempre as 7 cópias mais novas de cada pasta e recusando podar se não houver uma cópia com menos de 48 h; backups legados na raiz do remoto permanecem intactos.

**A cópia off-site sai cifrada** (age) para a chave pública `BACKUP_AGE_RECIPIENT` do `.env`: o Drive só guarda arquivos `.dump.age`, ilegíveis sem a chave privada (`AGE-SECRET-KEY-...`), que fica **só com você** (gerenciador de senhas + cópia offline), nunca na VPS. Com `RCLONE_REMOTE` e a chave pública ausente ou inválida, o backup faz as cópias locais de todos os bancos, não envia nada e termina com erro (a monitoria avisa e o deploy para). Os dumps locais da VPS (`./backups/central/` e `./backups/households/`) ficam sem cifra, para restaurar rápido.

**Restaurar um backup do Drive**: baixe o `.dump.age` e decifre **no seu computador**, onde está a chave privada: `age -d -i chave.txt -o arquivo.dump arquivo.dump.age`, mantendo o nome original, só sem o `.age` (o `restore.sh` descobre pelo nome com qual banco comparar). A chave nunca vai para a VPS. Copie para `/opt/finah/backups/` na VPS só o `.dump` aberto, com permissão 600, e rode `docker compose exec backup restore.sh /backups/<arquivo>.dump <banco_novo>` (restaura num banco novo e compara as contagens). **Apague o `.dump` aberto nos dois lugares em seguida**, no computador e na VPS (`rm /opt/finah/backups/<arquivo>.dump`): ele não tem cifra. Na VPS, copiar e apagar nessa pasta é como root, porque o backup a deixa com permissão 700.

**Produção (Google Drive):** `RCLONE_REMOTE=gdrive:finah-backups`, com escopo `drive.file` (o backup só enxerga os arquivos que ele mesmo criou, nunca o resto do Drive). Nas pastas `central/` e `households/<household_id>/`, a retenção remota apaga automaticamente cópias com mais de `REMOTE_RETENTION_DAYS` dias (padrão 60, sem lixeira) mantendo as 7 mais novas e exigindo cópia recente (< 48 h); arquivos legados gravados na raiz antes dessa estrutura ficam intocados.

O acesso usa um **cadastro próprio no Google** (client_id e client secret do dono dos backups), não o compartilhado do rclone, que [deixa de funcionar durante 2026](https://rclone.org/drive/#making-your-own-client-id). Para criar ou refazer a autorização:

1. No [Google Cloud Console](https://console.cloud.google.com/), com a conta que guarda os backups: crie um projeto, ative a **Google Drive API** e configure a tela de consentimento como **External**, só com o escopo `drive.file`.
2. Publique o app (**Audience → Publish app**). Em "Testing", a autorização vence a cada 7 dias e a cópia para de chegar.
3. Crie um cliente OAuth do tipo **Desktop app** e guarde o client ID e o client secret no gerenciador de senhas.
4. Na sua máquina, rode `rclone config` e crie o remoto `gdrive` (tipo `drive`, escopo `drive.file`), colando o ID e o secret quando ele pedir. Não passe o secret na linha de comando: ele ficaria no histórico do terminal.
5. Na VPS, guarde uma cópia do `/opt/finah/docker/backup/rclone/rclone.conf` atual, troque-o pelo novo (`rclone config file` mostra onde ele está na sua máquina) e rode `chmod 600` nele. Apague o da sua máquina.
6. Teste na VPS, em `/opt/finah`. A primeira saída precisa dizer "cópia cifrada enviada"; a segunda, `"status":"ok"` e `"offsite":"ok"`:
   ```bash
   timeout 300 docker compose exec -T backup backup.sh </dev/null
   timeout 60 docker compose exec -T backup cat /ops-status/backup/backup-status.json </dev/null
   ```
   Use `</dev/null` em todo `docker compose exec -T` digitado à mão: sem ele, no terminal do navegador do painel da VPS, o comando fica esperando o teclado mesmo depois de terminar e parece travado.

Token revogado ou conta trocada: repita a partir do passo 4 (com outra conta, desde o 1). O `rclone.conf` tem segredos: nunca vai para o Git, chat ou e-mail. Com um client_id novo, o rclone pode não enxergar a pasta antiga e criar outra `finah-backups`; não apague a antiga, que guarda backups mais velhos.

**Se só o envio ao Drive falhar**, o backup local continua valendo: o deploy mostra um aviso no GitHub Actions e segue, e a monitoria marca a falha. Se o dump, a validação ou a cifra de qualquer banco falhar, o deploy para antes de mexer na produção.

```bash
docker compose exec backup backup.sh                                   # backup agora (central + cada Família)
docker compose exec backup restore.sh latest                           # restaura o último da Família principal em finah_restore
docker compose exec backup restore.sh latest:finah_central central_chk # restaura o último do banco central
docker compose exec backup restore.sh latest:<household_id> hh_chk     # restaura o último de uma Família pelo UUID
docker compose exec backup restore.sh latest:legado finah_legado_chk   # restaura o último backup legado em /backups/daily
docker compose exec backup restore.sh /backups/households/<id>/daily/<arquivo>.dump outro_nome
```

Se `central/` ou `households/` já têm backup e o banco principal não está na lista de Famílias (por exemplo, `finah_central` perdido), `latest` recusa: use `latest:<household_id>` ou `latest:legado`.

### Ensaio mensal de restauração

Todo dia 1, às 04:30, o `ensaio.sh` abre o backup local mais recente num banco temporário (`finah_ensaio`), confere as linhas de todas as tabelas e os saldos de contas e carteiras contra o retrato gravado junto do backup (`.retrato`, mesma permissão do dump, nunca sai da VPS) e apaga o banco temporário, passe ou falhe. Não grava no banco em uso e só começa se houver espaço (2x o tamanho do banco + 1 GB). A conferência mede o disco de `/backups` (`BACKUP_DIR`), mas o banco temporário cresce no volume `pgdata`: ela só vale com os dois no mesmo disco. Se `BACKUP_DIR` for para outro disco, confira à mão o espaço onde fica o `pgdata`.

```bash
docker compose exec backup ensaio.sh                 # ensaio agora, no backup mais recente
docker compose logs backup | grep ensaio             # só tabela, contagem e passou/falhou
```

O resultado vai para `/ops-status/backup/restore-drill.json` e o `GET /api/health/ops` acusa (503) falha ou mais de 35 dias sem ensaio. Backup feito antes desta versão não tem retrato: rode `backup.sh` antes do primeiro ensaio manual. Se falhar, não apague backup nenhum: gere um novo com `backup.sh`, repita o `ensaio.sh` e, se continuar falhando, investigue antes do próximo ciclo de limpeza (14 dias).

### Conferência trimestral com a chave real (no seu computador)

O ensaio da VPS não prova que a cópia do Drive abre com a sua chave. A cada 3 meses, o dono dos backups faz, **no próprio computador** (a chave privada nunca vai para a VPS). Primeira data: **15/01/2027**; depois 15/04, 15/07 e 15/10.

1. Baixe do Drive, da pasta `finah-backups/central/daily` ou `finah-backups/households/<id>/daily`, o `.dump.age` mais recente.
2. Decifre: `age -d -i chave.txt -o backup.dump finah-AAAAMMDD-HHMMSS.dump.age`.
3. Se tiver o `pg_restore` na máquina, rode `pg_restore --list backup.dump`: a lista de tabelas precisa aparecer sem erro. Sem ele, o passo 2 sem erro já vale.
4. Apague o `backup.dump` (tem seus dados sem cifra) e anote a data e o resultado.

### Restaurar

O `restore.sh` nunca toca em nenhum banco em uso (Família ou `finah_central`). Para testar o último backup do central num banco novo: `docker compose exec backup restore.sh latest:finah_central finah_central_restore` (ou `latest:<household_id>` para uma Família específica). O banco que ele cria (e o do ensaio) nasce do `template0` e fechado para `PUBLIC` e `finah_admin`; o nome do destino aceita só letras minúsculas, números e `_`. Ele serve para **testar uma cópia**, não para a troca de um banco em uso. Se já existir um banco com o nome de destino e ele não estiver em uso, o `restore.sh` o apaga e recria sem perguntar: nunca use como destino o nome de um banco guardado.

**Restaurar de verdade** (desastre) **nunca começa apagando o banco em uso.** Quando há um banco em uso, restaure a cópia num banco **separado** e confira os dados antes de trocar os nomes. Se o estado da troca ficar incerto ou não for possível confirmar que o banco guardado ficou fechado, **mantenha os serviços parados e chame o DevOps**; a volta aprovada vale apenas quando a troca foi confirmada e falhou a validação prevista. Nenhum passo apaga o banco anterior: ele fica guardado, fechado, até ordem escrita do CEO.

Em servidor, tudo isto só com **ordem escrita do CEO no dia**, executado por quem o procedimento aprovado e ensaiado indicar (sem delegação avulsa), com os blocos conferidos do roteiro de volta do dado (que ficam fora do repositório). Esses blocos são **de cada versão**: foram feitos e ensaiados para um banco só, e comparam senha e segundo fator, e encerram as sessões, no banco da Família. Com o `finah_central` ativo (fase 1), **pare aqui**. A restauração precisa de um procedimento próprio para essa fase, aprovado e ensaiado, inclusive quanto a quem executa. **Não digite estes passos à mão.** O que o GUIA descreve é o desenho, para saber o que esperar:

1. **Escolher a cópia.** Um `.dump` de `/backups` e o `.retrato` que o acompanha (o retrato nunca sai da VPS, então só essa cópia pode ser conferida contra ele). Antes de qualquer outra coisa, fazer uma cópia protegida desses dois arquivos, fora da limpeza automática: a limpeza conta arquivos e pode apagar justamente a cópia escolhida. Se faltar o `.retrato` correspondente, inclusive quando só restar a cópia do Drive, **pare aqui** até existir um procedimento próprio para cópia sem retrato, aprovado e ensaiado.
2. **Restaurar num banco novo**, com nome que ainda não existe, sem tocar no banco em uso. Antes, conferir que há espaço em disco para o banco novo.
3. **Conferir a cópia antes de trocar.** A restauração precisa terminar sem erro, e as contagens e os saldos precisam bater com o `.retrato`, inclusive para cópias com esquema anterior. Se a restauração falhar ou os valores divergirem, pare. O banco em uso continua intacto.
4. **Guardar o estado atual.** Fazer um backup do banco em uso e protegê-lo também. É o que existe de mais recente se for preciso voltar.
5. **Trocar por renomear**, com app, worker e backup parados e sem nenhuma conexão aberta: o banco em uso passa a ter um nome de "guardado" e o restaurado assume o nome de uso, tudo numa única operação. O banco guardado fica fechado para o app. O que foi lançado depois da cópia só existe nele. Se a conferência mostrar que os dois bancos mantiveram os nomes originais, siga o roteiro aprovado para retomar os serviços sem renomear nenhum banco. O DevOps verifica a causa. Se o estado da troca ficar incerto (não for possível confirmar qual banco ficou com cada nome) ou não for possível confirmar que o banco guardado ficou fechado, **pare, mantenha os serviços parados e chame o DevOps** antes de qualquer outro comando.
6. **Validar a troca confirmada antes e depois de subir o app.** Só avance com os nomes trocados e o banco guardado confirmado como fechado; em estado incerto ou sem essa confirmação, **mantenha os serviços parados e chame o DevOps**. Aplique as migrações e confira se o total aplicado corresponde ao esperado para a versão do app que vai subir. Confira novamente as contagens e os saldos contra o retrato. Compare as credenciais nos dois bancos para impedir que senhas ou segundos fatores antigos voltem a valer. Só depois dessas conferências e do encerramento das sessões, suba app e worker e conclua as validações previstas (saúde, login e geração diária sem repetição). Cada pessoa entra de novo.
7. **Volta aprovada: apenas quando a troca foi confirmada e falhou a migração ou a validação prevista no passo 6.** Não use a volta se os nomes não mudaram, se o estado da troca estiver incerto ou se não foi possível confirmar que o banco guardado ficou fechado: em estado incerto ou sem confirmação do fechamento, **mantenha os serviços parados e chame o DevOps**. Na volta, com os serviços parados, o procedimento leva para o banco guardado a senha, o segundo fator e as sessões encerradas no banco novo antes de devolver os nomes ao que eram e fechar o banco que falhou. Confira os acessos (inclusive o fechamento do banco que falhou) antes de subir os serviços no banco anterior; se o estado ou os acessos não puderem ser confirmados, **mantenha os serviços parados e chame o DevOps**. A volta não roda migrações. O que foi lançado no banco novo fica só nele, para refazer à mão. Só então se decide o destino do banco que falhou, depois de copiá-lo.
8. **Limpeza só depois,** por ordem escrita do CEO: apagar um banco guardado é um passo separado, de propósito.

Se o banco em uso se perdeu, os passos 4 a 7 não têm banco para guardar nem para onde voltar: **pare aqui**, sem exceção por autorização avulsa, até existir um procedimento próprio, aprovado e ensaiado, que indique quem executa (e respeite as paradas da fase 1 e da cópia sem retrato). Migrar, conferir e encerrar as sessões antes de subir o app continua valendo.

Em perda total (desastre total), não há banco em uso para comparar nem guardar, e a proteção do passo 6 não existe. **Pare aqui** em qualquer fase, inclusive na fase 1, sem exceção por autorização avulsa: aguarde um procedimento próprio, aprovado e ensaiado, que indique quem executa e cubra os bancos da mesma data (na fase 1, o central e os bancos de Família), as migrações, as conferências e o encerramento das sessões antes da subida do app e do worker. Depois, cada pessoa troca a senha e refaz o segundo fator, porque os do backup podem ser antigos.

## Estrutura

Veja a seção "Estrutura" do [CLAUDE.md](../CLAUDE.md). Pontos de entrada fora do Next (`src/worker`, `src/db/migrate.ts`) são empacotados com esbuild em `dist/*.mjs` e rodam na mesma imagem do app (`src/db/seed.ts` fica fora da imagem de produção e é usado só em desenvolvimento e testes).
