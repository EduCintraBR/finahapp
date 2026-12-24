# Finah — Controle Financeiro do Casal

App web self-hosted para um casal (2 usuários) controlar uma conta principal compartilhada e cartões de crédito. Prioridade absoluta: **precisão contábil — nenhum centavo errado**. Segunda prioridade: uso rápido no celular (PWA).

Leia antes de qualquer tarefa de domínio: `docs/SPEC.md` (regras e decisões) e `docs/ROADMAP.md` (fase atual e critérios de pronto).

## Stack

- Next.js (App Router) + TypeScript `strict` — `output: 'standalone'`
- Tailwind CSS + shadcn/ui + Lucide + Recharts
- PostgreSQL 16+ via Drizzle ORM (`src/db/schema.ts`), migrações com drizzle-kit em `drizzle/`
- Auth.js — provider de credenciais (email + senha argon2id), sessão JWT de 30 dias, sem tabelas de sessão
- Zod para toda entrada (forms, Server Actions, linhas de import)
- Vitest + fast-check; testes de banco com PGlite (`@electric-sql/pglite`)
- Jobs: pg-boss em container `worker` separado
- PWA instalável (manifest + service worker; não precisa funcionar offline)
- pnpm. Ao instalar dependências, use as versões estáveis atuais e fixe-as no package.json.

## Comandos

(manter esta lista atualizada)

- `pnpm dev` · `pnpm build` (Next standalone + os scripts de `dist/` que rodam fora do Next: worker, migrate, papéis e banco central) · `pnpm lint` · `pnpm typecheck` (`next typegen && tsc`)
- `pnpm format` / `pnpm format:check` (Prettier; o CI checa)
- `pnpm test` (unit + domínio, `src/**/*.test.ts`) · `pnpm test:acceptance` (PGlite + migrações, `tests/acceptance/`)
- `TEST_DATABASE_URL=postgres://… pnpm test:roles` (Postgres real, `tests/postgres/`; rode `pnpm build:scripts` antes; só aceita Postgres local de teste, sem parâmetros, com um superusuário; não lê o `.env`)
- `pnpm test:e2e` (Playwright/Chromium em 375px contra `next dev :3100` com `NEXT_DIST_DIR=.next-e2e`, que roda ao lado do `pnpm dev` do dia a dia, e o banco **separado** `finah_e2e`; precisa de `docker compose up -d db`)
- `pnpm ui:shots [nome] [filtro]` (capturas de todas as telas no celular (375, 390, 430), no iPad (820×1180, 1180×820) e no desktop (1280, 1440) em `tmp/ui-shots/<nome>/<tamanho>/`; `UI_SHOTS_SIZES=375,820,1180,1440` limita os tamanhos; contra o banco **separado** `finah_shots` com dados fictícios e `next dev :3200`; o filtro também vale para os painéis abertos; `UI_SHOTS_THEME=light` captura no tema claro; `UI_SHOTS_HIDE=1` captura com os valores ocultos; precisa de `docker compose up -d db`)
- `pnpm db:generate` (drizzle-kit generate) · `pnpm db:generate:central` (migrações do banco central em `drizzle-central/`, EDU-80) · `pnpm db:migrate` (`db:roles` → `db:central prepare`, `migrate` e `grants` → banco da Família → `db:roles`; só para o banco local) · `pnpm db:migrate:households` (aplica `drizzle/` em cada Família do central; quem grava a `schema_version` é o passo `grants`; uma Família que falha fica "Em manutenção" e as outras seguem, EDU-86) · `pnpm db:seed` · `pnpm worker` (lêem o `.env`)
- `pnpm db:backfill:central` (`household | accounts | --conferir`: cópia manual das contas de `users` para o central, EDU-81; no Compose, `docker compose --profile backfill run --rm backfill [--conferir]`, fora do `up` e do `migrate`; em servidor, a cópia só roda com ordem escrita do CEO no dia, e o `--conferir` não grava nada; na dev, veja o comando no docs/GUIA.md)
- `pnpm check:migrations [base]` (compara `drizzle/` e `drizzle-central/` com o ponto em que a branch saiu da base (`git merge-base`), padrão `origin/dev`: migração existente editada/apagada, migração nova destrutiva sem `-- destrutiva-aprovada: EDU-NN`, ou abertura de permissão como `GRANT ... TO PUBLIC`, `SECURITY DEFINER` e `ALTER ROLE` fora da lista revisada pela Cibersecurity falha; roda no CI em todo PR)
- `docker compose up -d --build` (db, migrate one-shot, app, worker, provisioner, backup; caddy com `--profile vps`; só em máquina local ou instalação nova)
- `STATE_DIR=<pasta> bash scripts/publicar.sh` (atualizar servidor no ar: build → migrate → só então troca app e worker)
- `bash scripts/ci-ensaio-fase-0.sh` (publicação com falha e ensaio da fase 1 em Docker real com dados inventados; só roda no GitHub Actions)
- `bash scripts/ci-ensaio-troca-dois-bancos.sh` (ensaio de `scripts/troca-dois-bancos.sh`, blocos 0 a 11, em Docker real com dados inventados; só roda no GitHub Actions)
- `bash scripts/ci-ensaio-volta-dois-bancos.sh` (ensaio de `scripts/volta-dois-bancos.sh` em 8 cenários, em Docker real com dados inventados; só roda no GitHub Actions)
- `docker compose exec backup backup.sh` · `docker compose exec backup restore.sh latest` (em servidor, os dois à mão só com ordem escrita do CEO; na dev, com `-p finah-dev`; o `backup.sh` é um backup de verdade: grava, limpa cópias antigas e envia)
- `SMOKE_MAQUINA_DESCARTAVEL=sim-pode-apagar bash scripts/compose-smoke.sh` (stack do zero → seed → 2 logins → PWA → worker → backup/restore → provas com duas Famílias fictícias; roda no GitHub Actions sem a variável e recusa fora dele sem essa confirmação; apaga contêineres e volumes do projeto `finah-smoke` no fim e troca a imagem `finah-backup:local`: só em máquina descartável, sem dados e com `.env` de teste, nunca em servidor nem com o Docker apontado para outra máquina)
- `pnpm tsx scripts/generate-icons.tsx` (regera os PNGs do PWA em `public/icons/`)
- `VPS=root@<ip> bash scripts/sync-db-to-vps.sh` (copia o banco local para a VPS e **substitui o banco de lá**; recusa se a VPS já tiver o banco central; só para a carga inicial e só com ordem escrita do CEO; ver docs/GUIA.md)

Notas do Next 16: middleware agora é `src/proxy.ts`; `next lint` não existe (use `pnpm lint`); docs da versão instalada em `node_modules/next/dist/docs/`.

## Estrutura

```
src/
  app/                 rotas, layouts, Server Actions finas (só orquestram)
  domain/              REGRAS PURAS — sem Next, sem DB, sem Date.now() implícito
    money.ts           centavos, parse/format BRL, split de parcelas
    dates.ts           aritmética de DATE 'YYYY-MM-DD', meses, dia de fechamento
    card/              resolveInvoice, buildInstallments, anticipation, refund, limit
    reports/           competência (bruto), caixa (mensal), projeção
    recurring/         geração de ocorrências
    reconciliation/    scoring e atribuição 1:1 de matches
    stock/             Casa (D81+): medida em inteiros (g/ml/un), quantidade por movimentos, FEFO, código do lote, reposição, remédios e embalagem aberta
  server/              serviços que unem domain + db, sempre em db.transaction()
  db/                  schema.ts, client.ts, seed.ts, seed-data.ts, queries/ (fórmulas canônicas em SQL)
  importers/           ofx.ts, csv/nubank-card.ts, csv/nubank-account.ts, ...
  worker/              entrypoint do container worker (pg-boss: heartbeat, geração de fixos e benefícios)
tests/acceptance/      cenários de ponta a ponta contra Postgres real (PGlite)
```

## Invariantes de domínio — NUNCA violar

1. **Dinheiro é inteiro em centavos** (`number`, coluna BIGINT mode 'number'). Proibido `float` para dinheiro, `toFixed` para cálculo, ou `parseFloat` de input. Converter para reais só na camada de apresentação (`formatBRL`).
2. **Datas de negócio são strings `'YYYY-MM-DD'`** (coluna DATE mode 'string'). Nunca `new Date('2026-10-16')` para lógica (vira UTC e muda o dia em America/Sao_Paulo). "Hoje" vem de uma função `today(tz = 'America/Sao_Paulo')` injetável.
3. **Saldo, limite e total de fatura NUNCA são armazenados** — sempre derivados (fórmulas abaixo). Não crie colunas de cache sem discutir antes.
4. **Toda compra no cartão = 1 transaction (EXPENSE) + 1 installment_plan + N invoice_items.** À vista é plano de 1 parcela. Σ parcelas = total; o resto do arredondamento vai na **1ª parcela**.
5. **Alocação de fatura:** a compra vai para a fatura do cartão com a **menor `closing_date` > data da compra**. Faturas são materializadas com datas reais e editáveis; se não existir, crie a partir de `closingDay/dueDay` (dia inexistente no mês → último dia do mês).
6. **`INVOICE_PAYMENT` não é gasto.** Ele só mexe no saldo e no limite. Gasto vem das transactions EXPENSE (bruto) e dos invoice_items (mensal). Contar os dois = contagem dupla.
7. **Lançamentos financeiros não são apagados fisicamente**: `deleted_at` (transactions) ou `status = CANCELLED/ANTICIPATED` (invoice_items). Toda mutação relevante grava `audit_log`. **Exceção (D100):** excluir uma Família, a pedido do titular, apaga os dados dela de verdade.
8. **Toda operação de escrita multi-tabela roda em `db.transaction()`** (compra parcelada, antecipação, estorno, baixa, conciliação).
9. Valores em `transactions` são sempre > 0 (direção vem de `kind`). Valores em `invoice_items` são assinados (crédito/estorno < 0).
10. Constraints do banco são a última linha de defesa, não a validação: valide com Zod e regras de domínio antes, com mensagens em pt-BR.

## Fórmulas canônicas

Implementações de referência em SQL em `tests/acceptance/card-ledger.test.ts` — o código de produção deve produzir os mesmos números.

- **Saldo da conta** = `opening_balance` + Σ entradas − Σ saídas, só `status = POSTED`, não deletadas, **com `posted_date` ≤ a data de corte** (hoje no "Saldo atual"; lançamento com data futura é _agendado_ e só entra no dia). `getAccountBalance` exige a data de corte.
- **Limite disponível** = `limit_total` − Σ invoice_items `ACTIVE` do cartão (todas as faturas) + Σ `INVOICE_PAYMENT` POSTED do cartão. `limit_total` NULL → limite não rastreado (cartão adicional de terceiro). Pode ficar > limite total (saldo credor).
- **Total da fatura** = Σ invoice_items `ACTIVE` da fatura.
- **Aporte:** INCOME com `funding_for_transaction_id` (cobre o saldo que faltou ao pagar, com observação) entra no Saldo da conta mas **não** em "Entrou"/receitas.
- **Pagamento antecipado:** despesa pendente (sem empréstimo) paga em mês **anterior** ao do vencimento vira um lançamento de pagamento (`anticipates_transaction_id`, na data paga, `estimated_amount_cents` = previsto; desconto = previsto − pago) e a original fica `ANTICIPATED`: fora de saldo, Gasto Bruto/Mensal, "Saiu" e "A pagar" (queries que filtram `<> 'CANCELLED'` precisam excluir `ANTICIPATED` também).
- **Empréstimo:** o valor recebido (INCOME com `loan_id`) entra no Saldo da conta mas **não** em "Entrou"/receitas; as parcelas são EXPENSE PENDING (`loan_installment_number`); falta pagar = Σ parcelas PENDING; desconto = `estimated_amount_cents` − `amount_cents` (acréscimo se negativo).
- **Saldo da carteira de benefícios** = Σ `INCOME` POSTED − Σ `EXPENSE` POSTED com `benefit_wallet_id`, não deletadas. Fica fora do Saldo da conta (`bank_account_id` é nulo nessas transações) e nunca é armazenado; os gastos dela contam em Gasto Bruto/Mensal.
- **Gasto Bruto do mês** (competência) = Σ EXPENSE (conta + cartão) por `transaction_date` − Σ `refund_records.amount` por `refund_date`. Exclui `source = ONBOARDING`.
- **Gasto Mensal do mês** (caixa) = Σ EXPENSE do lado conta (por `due_date`, ou `posted_date` se à vista; parcela de empréstimo paga, por `posted_date`) + Σ invoice_items ACTIVE das faturas com `due_date` no mês + Σ `ANTICIPATION_PAYMENT` do mês.
- **Estoque da Casa** (D81–D90, área separada: nada da Casa toca nas Finanças): quantidade de um lote = Σ `stock_movements` não cancelados (embalagens inteiras), nunca armazenada e nunca negativa; a do produto = Σ lotes; peso e volume em gramas e ml inteiros (como os centavos); o "Abri" (D90) tira 1 embalagem e cria o lote aberto numa transação, sem mudar o total do produto.
- **Projeção de mês futuro** = receitas previstas (templates INCOME) − (templates FIXED + estimativas RECURRING_VARIABLE + invoice_items já agendados nas faturas que vencem no mês). Ocorrências de meses futuros são calculadas em memória, não persistidas.

## Convenções

- Código e identificadores em inglês; **toda UI e mensagens de erro em pt-BR**.
- Formatação BRL com `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`; o campo de valor (`MoneyInput`) tem máscara de centavos primeiro (digitar 1234 mostra "12,34"; `maskMoneyInput` em `domain/money.ts`), e o servidor segue aceitando "1.234,56", "1234,56" e "1234.56" (importação).
- Mobile-first: toda tela deve funcionar em 375px de largura. Ações frequentes (lançar, dar baixa) a no máximo 2 toques da home.
- Server Actions retornam `{ ok: true, data } | { ok: false, error }` — nunca lançam para o cliente.
- Identidade: `createdByUserId` = quem lançou (sessão). `beneficiaryUserId` = de quem é o gasto (null = casal).

### Glossário

| No código   | Na tela     | Significado                                                                   |
| ----------- | ----------- | ----------------------------------------------------------------------------- |
| `household` | **Família** | Espaço compartilhado de um casal/grupo de usuários (D100).                    |
| `stock`     | **Casa**    | Módulo de estoque doméstico (`/casa`, D81). Nunca usar "Casa" para a Família. |

## Fluxo de trabalho

- **Regra de domínio nova ou alterada → teste primeiro em `src/domain/`**. Para dinheiro, inclua property test (fast-check) do invariante de soma.
- Mudou o schema → `pnpm db:generate`, revise o SQL gerado, nunca edite nem apague migração que já está na `dev`.
- **Migração em duas fases:** a versão anterior do app tem que funcionar com o banco novo. Primeiro publique o código que não usa mais a tabela/coluna/tipo; só numa publicação seguinte tire o item do banco. `DROP` de tabela, coluna ou tipo, `RENAME`, mudança de tipo de coluna, `SET NOT NULL`, coluna nova `NOT NULL` sem `DEFAULT`, `TRUNCATE` e `DELETE` numa migração nova exigem a linha `-- destrutiva-aprovada: EDU-NN` (a issue que aprovou a 2ª fase); o CI roda `pnpm check:migrations` e barra sem ela. Detalhes em docs/GUIA.md.
- Antes de dizer que terminou: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:acceptance` (e `pnpm test:e2e` se mexeu em tela).
- Páginas autenticadas ficam em `src/app/(app)/` (segmento `force-dynamic`): nada ali pode rodar no `next build`.
- Front-end: usou classe nova do tema (ou token novo, que vai sempre no `@theme` do `globals.css`)? Rode `pnpm build` ou `pnpm test` e versione o `src/lib/cn-tables.ts` reescrito (o `cn-tables.test.ts` falha se ficar velho). O `force-dynamic` do `(app)/layout.tsx` fica.
- Drizzle: não use subconsulta correlacionada dentro de `sql` referenciando a tabela externa (ex.: `invoices.id`) numa query de tabela única: a coluna sai sem qualificação e a soma vira zero em silêncio. Prefira agregações agrupadas (ver `invoiceRows` em `src/db/queries/cards.ts`) e cubra queries de tela com teste de aceitação.
- Ambiguidade de regra financeira → pare e pergunte; não invente comportamento.

## Fora do escopo (v1)

Divisão de gastos entre o casal, conta PJ, investimentos/poupança (metas de economia), bots/mensageria (Telegram, WhatsApp). Várias Famílias (multi-tenant) saiu desta lista: está em planejamento (D100), fora da produção até o CEO liberar o piloto. (Orçamento por categoria e teto do mês entraram depois, na D79.)
