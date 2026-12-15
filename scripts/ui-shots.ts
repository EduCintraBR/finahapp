/**
 * Capturas de tela de todas as rotas no celular, no iPad e no desktop, para comparar antes e depois de mudanças de
 * UI. Uso: `pnpm ui:shots [nome] [filtro]` → tmp/ui-shots/<nome>/<tamanho>/*.png e i/*.png (painéis, em 375px).
 * Tamanhos em SIZES (m = 375×812 e d = 1280×800 mantêm as pastas de antes); `UI_SHOTS_SIZES=375,820,1180,1440`
 * captura só esses (o mínimo de cada PR de tela do redesign).
 *
 * Cria do zero o banco SEPARADO `finah_shots` (no Postgres do .env) com dados fictícios de ~3 meses, relativos a hoje,
 * sobe `next dev` na porta 3200 (NEXT_DIST_DIR=.next-shots, ao lado do `pnpm dev`) e derruba no fim.
 * Nunca toca no banco de uso real. Precisa de `docker compose up -d db`.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { chromium, devices, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { and, asc, eq, gt } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { FOUNDING_HOUSEHOLD_ID } from '../src/db/backfill-central';
import { createCentralDb } from '../src/db/central-client';
import { accounts, households, memberships } from '../src/db/central-schema';
import { createDb, type AnyDB } from '../src/db/client';
import {
  benefitWallets,
  categories,
  invoices,
  stockCategories,
  stockPeople,
  transactions,
  users,
} from '../src/db/schema';
import { seed, seedConfigFromEnv } from '../src/db/seed';
import { EXPECTED_SCHEMA_VERSION } from '../src/db/schema-version';
import {
  addDays,
  addMonths,
  dateInMonth,
  diffMonths,
  monthStart,
  toMonthParam,
  today,
  type ISODate,
} from '../src/domain/dates';
import { HIDE_VALUES_COOKIE } from '../src/lib/hide-values';
import { deriveKey, seal } from '../src/server/auth/secret-box';
import { base32Encode, totpCode, totpStep } from '../src/server/auth/totp';
import { createBenefitCard, createBenefitSpend, generateBenefitCredits } from '../src/server/benefits';
import { setBudget } from '../src/server/budgets';
import { createCardPurchase, createOnboardingPlan } from '../src/server/card-purchases';
import { createSubcategory } from '../src/server/categories';
import { createCard } from '../src/server/cards';
import { confirmPayment, createEntry } from '../src/server/entries';
import { invoiceTotals, payInvoice } from '../src/server/invoice-ops';
import { importCardStatement } from '../src/server/imports';
import { createLoan } from '../src/server/loans';
import { createTemplate, endTemplate, generateOccurrences } from '../src/server/recurring';
import * as S from '../src/server/schemas';
import {
  addStockLot,
  consumeStock,
  createStockLocation,
  createStockProduct,
  createSuggestedStockCategories,
  createSuggestedStockPeople,
  openStockLot,
  repackStock,
} from '../src/server/stock';
import { productDetail } from '../src/db/queries/stock';
import {
  stockLotInput,
  stockOpenInput,
  stockProductInput,
  stockRepackInput,
} from '../src/server/stock-schemas';

if (!process.env.DATABASE_URL)
  throw new Error('ui:shots: defina DATABASE_URL no .env (Postgres do docker compose).');

const DB_NAME = 'finah_shots';
const CENTRAL_DB_NAME = 'finah_shots_central';
const PORT = 3200;
const BASE = `http://localhost:${PORT}`;
const AUTH_SECRET = 'ui-shots-secret-nao-usar-em-producao-0123456789';
const TOTP = base32Encode(Buffer.from('finah-ui-shots-totp!'));
const USER = { email: 'eduardo@shots.test', password: 'senha-shots-eduardo' };

const [label = 'atual', filter] = process.argv.slice(2);
/** UI_SHOTS_THEME=light: captura no tema claro (o padrão do app é o escuro) */
const THEME = process.env.UI_SHOTS_THEME === 'light' ? 'light' : null;
/** UI_SHOTS_HIDE=1: captura com os valores ocultos (o olho do cabeçalho ligado) */
const HIDE = process.env.UI_SHOTS_HIDE === '1';
const OUT = `tmp/ui-shots/${label}`;

const dbUrl = (name: string) => {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${name}`;
  return u.toString();
};

/** Centavos → "1234,56" (formato aceito pelos schemas), sem float. */
const brl = (c: number) => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`;

// ───────────────────────────── dados fictícios ─────────────────────────────

async function populate(db: AnyDB, hoje: ISODate) {
  const m0 = monthStart(hoje);
  /** dia `day` do mês `offset` (0 = atual, -1 = anterior…) */
  const d = (offset: number, day: number) => dateInMonth(addMonths(m0, offset), day);
  const month = (offset: number) => toMonthParam(addMonths(m0, offset));
  const start = d(-2, 1);

  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Eduardo',
      SEED_USER1_EMAIL: USER.email,
      SEED_USER1_PASSWORD: USER.password,
      SEED_USER1_COLOR: '#2563eb',
      SEED_USER2_NAME: 'Viviane',
      SEED_USER2_EMAIL: 'viviane@shots.test',
      SEED_USER2_PASSWORD: 'senha-shots-viviane',
      SEED_USER2_COLOR: '#db2777',
      SEED_ACCOUNT_NAME: 'Conta principal',
      SEED_OPENING_BALANCE: '8.450,00',
      SEED_OPENING_BALANCE_DATE: start,
    }),
  );
  await db
    .update(users)
    .set({ totpSecret: seal(TOTP, deriveKey(AUTH_SECRET)), totpEnabledAt: new Date() })
    .where(eq(users.email, USER.email));

  const us = await db.select().from(users);
  const edu = us.find((u) => u.email === USER.email)!.id;
  const vivi = us.find((u) => u.email !== USER.email)!.id;
  const cats = await db.select().from(categories);
  const cat = (name: string, kind: 'EXPENSE' | 'INCOME' = 'EXPENSE') =>
    cats.find((c) => c.name === name && c.kind === kind)!.id;
  const who = (w?: string) => (w === 'v' ? vivi : w === 'e' ? edu : undefined);
  const ctx = (day: ISODate = hoje, userId = edu) => ({
    db,
    userId,
    householdId: FOUNDING_HOUSEHOLD_ID,
    today: day,
  });
  // subcategorias (D77): as telas do menu Categorias não ficam vazias
  for (const name of ['Hortifruti', 'Açougue'])
    await createSubcategory(ctx(), { parentId: cat('Mercado'), name, aliases: [] });

  const tpl = (o: Record<string, string>) =>
    createTemplate(ctx(start), S.templateInput.parse({ startMonth: month(-2), paymentMethod: 'PIX', ...o }));
  const income = { type: 'FIXED', direction: 'INCOME', paymentMethod: 'BANK_TRANSFER' };
  await tpl({
    ...income,
    description: 'Salário Eduardo',
    categoryId: cat('Salário CLT', 'INCOME'),
    amount: '7.800,00',
    dayOfMonth: '5',
    beneficiaryUserId: edu,
  });
  await tpl({
    ...income,
    description: 'Salário Viviane',
    categoryId: cat('Salário CLT', 'INCOME'),
    amount: '5.200,00',
    dayOfMonth: '28',
    beneficiaryUserId: vivi,
  });
  const bill = (
    type: string,
    description: string,
    c: string,
    amount: string,
    day: string,
    pm: string,
    w?: string,
  ) =>
    tpl({
      type,
      direction: 'EXPENSE',
      description,
      categoryId: cat(c),
      amount,
      dayOfMonth: day,
      paymentMethod: pm,
      ...(w ? { beneficiaryUserId: who(w)! } : {}),
    });
  await bill('FIXED', 'Aluguel apartamento', 'Moradia', '2.350,00', '10', 'BOLETO');
  await bill('FIXED', 'Condomínio', 'Moradia', '680,00', '8', 'BOLETO');
  await bill('FIXED', 'Internet fibra 500 mega', 'Contas da casa', '99,90', '18', 'AUTO_DEBIT');
  await bill('RECURRING_VARIABLE', 'Conta de luz', 'Contas da casa', '210,00', '22', 'BOLETO');
  await bill('RECURRING_VARIABLE', 'Água e esgoto', 'Contas da casa', '95,00', '15', 'BOLETO');
  await bill('FIXED', 'Escola das crianças', 'Filhos', '1.450,00', '5', 'BOLETO');
  await bill('FIXED', 'Academia', 'Cuidados pessoais', '119,90', '12', 'DEBIT', 'v');
  // os três estados raros da lista de Fixos (Tags "Encerrado em", "Começa em" e "Desativado") aparecem nas capturas
  await tpl({
    type: 'FIXED',
    direction: 'EXPENSE',
    description: 'Curso de inglês',
    categoryId: cat('Filhos'),
    amount: '320,00',
    dayOfMonth: '20',
    endMonth: month(-1),
  });
  await tpl({
    type: 'RECURRING_VARIABLE',
    direction: 'EXPENSE',
    description: 'Seguro do carro',
    categoryId: cat('Contas da casa'),
    amount: '180,00',
    dayOfMonth: '25',
    paymentMethod: 'BOLETO',
    startMonth: month(1),
  });
  const parado = await tpl({
    type: 'FIXED',
    direction: 'EXPENSE',
    description: 'Revista digital',
    categoryId: cat('Assinaturas'),
    amount: '19,90',
    dayOfMonth: '3',
  });
  await endTemplate(ctx(start), parado.id, addMonths(m0, -3)); // antes do 1º mês: fica Desativado

  const card = async (o: Record<string, string>) =>
    (await createCard(ctx(start), S.cardInput.parse({ ...o }))).id;
  const nubank = await card({
    name: 'Nubank Ultravioleta',
    issuer: 'Nubank',
    last4: '4821',
    limitTotal: '12.000,00',
    closingDay: '3',
    dueDay: '10',
  });
  const inter = await card({
    name: 'Inter Black',
    issuer: 'Banco Inter',
    last4: '0937',
    limitTotal: '9.500,00',
    closingDay: '25',
    dueDay: '5',
  });
  const extra = await card({
    name: 'Adicional da sogra',
    issuer: 'Itaú',
    last4: '1122',
    isAdditional: 'on',
    holderName: 'Maria Helena',
    closingDay: '15',
    dueDay: '22',
  });

  await tpl({
    type: 'FIXED',
    direction: 'EXPENSE',
    description: 'Netflix Premium',
    categoryId: cat('Assinaturas'),
    amount: '59,90',
    dayOfMonth: '14',
    paymentMethod: 'CREDIT_CARD',
    creditCardId: nubank,
  });
  await tpl({
    type: 'FIXED',
    direction: 'EXPENSE',
    description: 'Spotify Família',
    categoryId: cat('Assinaturas'),
    amount: '34,90',
    dayOfMonth: '20',
    paymentMethod: 'CREDIT_CARD',
    creditCardId: inter,
  });

  const onboarding = (
    cardId: string,
    description: string,
    total: string,
    n: string,
    current: string,
    c: string,
  ) =>
    createOnboardingPlan(
      ctx(start),
      S.onboardingInput.parse({
        cardId,
        description,
        total,
        installments: n,
        currentInstallment: current,
        purchaseDate: d(-5, 2),
        currentInvoiceMonth: month(-2),
        categoryId: cat(c),
      }),
    );
  await onboarding(nubank, 'Geladeira Brastemp Frost Free', '4.799,00', '10', '4', 'Casa e manutenção');
  await onboarding(inter, 'Passagens férias Nordeste', '3.240,00', '6', '2', 'Viagens');

  // [mês, dia, cartão, descrição, valor, categoria, parcelas, de quem]
  const purchases: [number, number, string, string, string, string, string?, string?][] = [
    [-2, 4, nubank, 'Supermercado Pão de Açúcar', '642,18', 'Mercado'],
    [-2, 9, nubank, 'iFood - Outback', '187,40', 'Alimentação fora'],
    [-2, 15, inter, 'Posto Shell', '280,00', 'Transporte'],
    [-2, 21, nubank, 'Zara Shopping Iguatemi', '459,70', 'Compras', '3', 'v'],
    [-2, 26, inter, 'Drogasil', '96,35', 'Saúde'],
    [-1, 2, nubank, 'Atacadão', '812,55', 'Mercado'],
    [-1, 6, nubank, 'Uber', '43,90', 'Transporte', '1', 'e'],
    [-1, 12, inter, 'Notebook Dell Inspiron 15', '4.299,00', 'Compras', '12', 'e'],
    [-1, 18, nubank, 'Cinema Cinemark + pipoca', '126,00', 'Lazer'],
    [-1, 26, inter, 'Petz - ração e areia', '238,40', 'Outros'],
    [0, 1, nubank, 'Hortifruti Natural da Terra', '154,32', 'Mercado'],
    [0, 4, nubank, 'Supermercado Pão de Açúcar', '701,09', 'Mercado'],
    [0, 7, nubank, 'Amazon - fone Bluetooth', '349,00', 'Compras', '2', 'e'],
    [0, 11, inter, 'Restaurante Coco Bambu - aniversário', '412,60', 'Alimentação fora'],
    [0, 16, nubank, 'Farmácia São Paulo', '78,45', 'Saúde', '1', 'v'],
    [0, 19, extra, 'Magazine Luiza - air fryer', '599,00', 'Casa e manutenção', '5'],
    [0, 22, nubank, 'Posto Ipiranga', '250,00', 'Transporte'],
    [0, 24, inter, 'Salão de beleza', '220,00', 'Cuidados pessoais', '1', 'v'],
    [0, 27, nubank, 'Mercado Livre - presente de aniversário', '189,90', 'Presentes'],
  ];
  for (const [off, day, cardId, description, amount, c, n = '1', w] of purchases) {
    const date = d(off, day);
    if (date > hoje) continue; // compra no futuro não existe
    await createCardPurchase(
      ctx(date, w === 'v' ? vivi : edu),
      S.cardPurchaseInput.parse({
        cardId,
        amount,
        installments: n,
        description,
        categoryId: cat(c),
        date,
        beneficiaryUserId: who(w),
      }),
    );
  }

  // [mês, dia, tipo, descrição, valor, categoria, meio, de quem, pago]
  const entries: [number, number, 'INCOME' | 'EXPENSE', string, string, string, string, string?, string?][] =
    [
      [-2, 12, 'EXPENSE', 'Feira de domingo', '86,50', 'Mercado', 'CASH'],
      [-2, 19, 'INCOME', 'Freela design logotipo', '1.200,00', 'Renda extra', 'PIX', 'v'],
      [-1, 3, 'EXPENSE', 'Pediatra Dra. Ana', '450,00', 'Filhos', 'PIX'],
      [-1, 21, 'EXPENSE', 'Barbeiro', '60,00', 'Cuidados pessoais', 'PIX', 'e'],
      [0, 2, 'EXPENSE', 'Conserto da máquina de lavar', '320,00', 'Casa e manutenção', 'PIX'],
      [0, 13, 'INCOME', 'Venda bicicleta usada OLX', '650,00', 'Renda extra', 'PIX'],
      [0, 20, 'EXPENSE', 'IPVA - parcela 3', '412,77', 'Transporte', 'BOLETO'],
      [0, 26, 'EXPENSE', 'Pizza sexta à noite', '94,00', 'Alimentação fora', 'PIX'],
      [1, 7, 'EXPENSE', 'Seguro do carro - parcela', '289,40', 'Transporte', 'BOLETO', undefined, 'false'],
    ];
  for (const [off, day, kind, description, amount, c, pm, w, paid = 'true'] of entries) {
    const date = d(off, day);
    if (date > hoje && paid === 'true') continue;
    await createEntry(
      ctx(date),
      S.entryInput.parse({
        kind,
        description,
        amount,
        categoryId: cat(c, kind),
        paymentMethod: pm,
        date,
        beneficiaryUserId: who(w),
        paid,
      }),
    );
  }

  await createLoan(
    ctx(d(-1, 10)),
    S.loanInput.parse({
      name: 'Empréstimo consignado',
      lender: 'Caixa',
      principal: '6.000,00',
      total: '7.320,00',
      installments: '12',
      receivedDate: d(-1, 10),
      firstDueDate: d(0, 10),
    }),
  );

  await createBenefitCard(
    ctx(start),
    S.benefitCardInput.parse({
      name: 'Flash',
      issuer: 'Flash',
      last4: '7788',
      creditRule: 'LAST_BUSINESS_DAY',
      startMonth: month(-2),
      wallets: [
        { name: 'Alimentação', monthlyCredit: '900,00', openingBalance: '320,00' },
        { name: 'Refeição', monthlyCredit: '660,00', openingBalance: '150,00' },
      ],
    }),
  );
  await generateBenefitCredits(db, hoje);
  const wallets = await db.select().from(benefitWallets);
  for (const [i, w] of wallets.entries()) {
    const date = d(0, Math.min(1 + i * 4, Number(hoje.slice(8))));
    await createBenefitSpend(
      ctx(date),
      S.benefitSpendInput.parse({
        walletId: w.id,
        amount: i ? '48,90' : '387,22',
        description: i ? 'Almoço restaurante por quilo' : 'Carrefour compra do mês',
        categoryId: cat(i ? 'Alimentação fora' : 'Mercado'),
        date,
      }),
    );
  }

  // contas dos fixos: paga o que venceu há mais de 10 dias (o resto fica pendente/vencido, para aparecer na tela)
  await generateOccurrences(db, hoje);
  const pending = await db.select().from(transactions).where(eq(transactions.status, 'PENDING'));
  for (const t of pending) {
    if (!t.dueDate || t.loanId || t.dueDate >= addDays(hoje, -10)) continue;
    await confirmPayment(
      ctx(t.dueDate),
      t.id,
      t.version,
      S.confirmPaymentInput.parse({ date: t.dueDate, amount: brl(t.amountCents) }),
    );
  }
  // faturas já vencidas: pagas no vencimento
  for (const inv of await db.select().from(invoices)) {
    if (inv.dueDate >= hoje) continue;
    const t = await db.transaction((tx) => invoiceTotals(tx, inv.id));
    const due = t.totalCents - t.paidCents;
    if (due > 0)
      await payInvoice(
        ctx(inv.dueDate),
        inv.id,
        S.invoicePaymentInput.parse({ amount: brl(due), date: inv.dueDate, paymentMethod: 'PIX' }),
      );
  }

  // fatura atual em aberto do Nubank (D98/D99): uma compra de hoje (cai nela em qualquer dia do mês) e um adiantamento
  // parcial, para a tela mostrar "Adiantado", "Falta pagar (até agora)", "Adiantar fatura" e "+ Lançar compra"
  await createCardPurchase(
    ctx(hoje, edu),
    S.cardPurchaseInput.parse({
      cardId: nubank,
      amount: '84,90',
      installments: '1',
      description: 'Padaria Real',
      categoryId: cat('Alimentação fora'),
      date: hoje,
      beneficiaryUserId: who(undefined),
    }),
  );
  const [open] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.creditCardId, nubank), gt(invoices.closingDate, hoje)))
    .orderBy(asc(invoices.closingDate))
    .limit(1);
  const openTotals = await db.transaction((tx) => invoiceTotals(tx, open!.id));
  await payInvoice(
    ctx(hoje),
    open!.id,
    S.invoicePaymentInput.parse({
      amount: brl(Math.floor((openTotals.totalCents - openTotals.paidCents) * 0.4)),
      date: hoje,
      paymentMethod: 'PIX',
    }),
  );

  // um lote de importação da fatura do Nubank (a fixture do E2E, trazida para perto de hoje), para a tela de revisão;
  // 6 dias antes: o arquivo fecha no dia 9 e o Nubank daqui fecha no dia 3
  const shift = diffMonths(monthStart(addDays(hoje, -20)), '2026-10-01');
  const ofx = readFileSync('tests/fixtures/nubank-card.ofx', 'latin1').replace(
    /<(DTPOSTED|DTSTART|DTEND|DTASOF)>(\d{4})(\d{2})(\d{2})/g,
    (_, tag: string, y: string, m: string, day: string) =>
      `<${tag}>${addDays(addMonths(`${y}-${m}-${day}`, shift), -6).replace(/-/g, '')}`,
  );
  await importCardStatement(ctx(), {
    cardId: nubank,
    fileName: 'Nubank_fatura.ofx',
    bytes: Buffer.from(ofx, 'latin1'),
  });

  // orçamentos (D79): o teto e algumas categorias, desde 3 meses atrás; Mercado mais apertado para mostrar os alertas
  for (const [name, value] of [
    [null, '9.000,00'],
    ['Mercado', '700,00'],
    ['Alimentação fora', '500,00'],
    ['Lazer', '400,00'],
    ['Moradia', '3.500,00'],
  ] as const) {
    await setBudget(
      ctx(),
      S.budgetInput.parse({ categoryId: name ? cat(name) : '', amount: value, fromMonth: month(-3) }),
    );
  }
  // Casa (D81 a D83): categorias sugeridas, locais e um estoque de despensa, água, limpeza e remédios
  await createSuggestedStockCategories(ctx());
  const stockCat = async (name: string) =>
    (await db.select().from(stockCategories).where(eq(stockCategories.name, name)))[0]!.id;
  const despensa = (await createStockLocation(ctx(), 'Despensa')).id;
  const area = (await createStockLocation(ctx(), 'Área de serviço')).id;
  const banheiro = (await createStockLocation(ctx(), 'Armário do banheiro')).id;
  // para quem (D89): os dois usuários, a filha e o bicho
  await createSuggestedStockPeople(ctx());
  const personId = async (name: string) =>
    (await db.select().from(stockPeople).where(eq(stockPeople.name, name)))[0]!.id;
  const liz = await personId('Liz');
  const molly = await personId('Molly');
  const products: [string, string, string, Record<string, string>, Record<string, string>[]][] = [
    [
      'Arroz branco',
      'Grãos',
      'WEIGHT',
      {
        minText: '10',
        minUnit: 'kg',
        targetText: '30',
        targetUnit: 'kg',
        defaultLocationId: despensa,
        repackShelfLifeMonths: '24',
        checkEveryMonths: '3',
      },
      [
        {
          packages: '4',
          packageName: 'pacote',
          contentText: '5',
          contentUnit: 'kg',
          expiryDate: addDays(hoje, 240),
          locationId: despensa,
          entryDate: addDays(hoje, -130),
        },
        {
          packages: '11',
          packageName: 'garrafa PET',
          contentText: '1,8',
          contentUnit: 'kg',
          expiryDate: addDays(hoje, 25),
          locationId: despensa,
          entryDate: addDays(hoje, -200),
        },
      ],
    ],
    [
      'Feijão preto',
      'Grãos',
      'WEIGHT',
      { minText: '5', minUnit: 'kg', defaultLocationId: despensa },
      [
        {
          packages: '3',
          packageName: 'pacote',
          contentText: '1',
          contentUnit: 'kg',
          expiryDate: addDays(hoje, -3),
          locationId: despensa,
          entryDate: addDays(hoje, -300),
        },
      ],
    ],
    [
      'Macarrão',
      'Massas',
      'WEIGHT',
      { defaultLocationId: despensa },
      [
        {
          packages: '6',
          packageName: 'pacote',
          contentText: '500',
          contentUnit: 'g',
          expiryDate: addDays(hoje, 400),
          locationId: despensa,
          entryDate: addDays(hoje, -10),
        },
      ],
    ],
    [
      'Água mineral',
      'Água',
      'VOLUME',
      {
        minText: '40',
        minUnit: 'L',
        defaultLocationId: area,
        expiryKind: 'REPLACE_BY',
        checkEveryMonths: '2',
      },
      [
        {
          packages: '6',
          packageName: 'galão',
          contentText: '5',
          contentUnit: 'L',
          expiryDate: addDays(hoje, 150),
          locationId: area,
          entryDate: addDays(hoje, -20),
        },
      ],
    ],
    [
      'Detergente',
      'Limpeza',
      'UNIT',
      { minText: '2', minUnit: 'un', defaultLocationId: area },
      [{ packages: '4', packageName: 'frasco', locationId: area, entryDate: addDays(hoje, -15) }],
    ],
    [
      'Sabão em pó',
      'Lavanderia',
      'WEIGHT',
      { defaultLocationId: area },
      [
        {
          packages: '1',
          packageName: 'caixa',
          contentText: '1,6',
          contentUnit: 'kg',
          locationId: area,
          entryDate: addDays(hoje, -30),
        },
      ],
    ],
    [
      'Dipirona 500 mg',
      'Remédios',
      'UNIT',
      {
        defaultLocationId: banheiro,
        isMedicine: 'on',
        medicineForm: 'TABLET',
        activeIngredient: 'dipirona',
        strength: '500 mg',
        openShelfLifeDays: '60',
        defaultPackage: 'caixa',
        defaultContentText: '10',
        contentUnit: 'un',
      },
      [
        {
          packages: '2',
          packageName: 'caixa',
          contentText: '10',
          contentUnit: 'un',
          expiryDate: addDays(hoje, 500),
          locationId: banheiro,
          entryDate: addDays(hoje, -60),
        },
      ],
    ],
    [
      'Xarope de ambroxol',
      'Remédios',
      'VOLUME',
      {
        defaultLocationId: banheiro,
        isMedicine: 'on',
        medicineForm: 'SYRUP',
        activeIngredient: 'ambroxol',
        strength: '15 mg/5 mL',
        openShelfLifeDays: '15',
      },
      [
        {
          packages: '2',
          packageName: 'frasco',
          contentText: '120',
          contentUnit: 'ml',
          expiryDate: addDays(hoje, 400),
          locationId: banheiro,
          entryDate: addDays(hoje, -20),
        },
      ],
    ],
    [
      'Vermífugo',
      'Remédios',
      'UNIT',
      {
        defaultLocationId: banheiro,
        isMedicine: 'on',
        medicineForm: 'TABLET',
        activeIngredient: 'praziquantel',
        strength: '50 mg',
        openShelfLifeDays: '30',
      },
      [
        {
          packages: '1',
          packageName: 'caixa',
          contentText: '4',
          contentUnit: 'un',
          expiryDate: addDays(hoje, 200),
          locationId: banheiro,
          entryDate: addDays(hoje, -10),
        },
      ],
    ],
  ];
  const people: Record<string, string[]> = {
    'Dipirona 500 mg': [liz],
    'Xarope de ambroxol': [liz],
    Vermífugo: [molly],
  };
  for (const [name, category, measure, fields, lots] of products) {
    const product = await createStockProduct(
      ctx(),
      stockProductInput.parse({
        name,
        categoryId: await stockCat(category),
        measure,
        personIds: people[name] ?? [],
        ...fields,
      }),
    );
    for (const lot of lots) await addStockLot(ctx(), stockLotInput.parse({ productId: product.id, ...lot }));
    // o detergente acabando (abaixo do mínimo), com a baixa no histórico
    if (name === 'Detergente')
      await consumeStock(ctx(), {
        productId: product.id,
        kind: 'USE',
        packages: 3,
        lotId: null,
        date: hoje,
        notes: null,
      });
    // embalagem aberta (D90): uma caixa de dipirona aberta há 5 dias, com 3 comprimidos já usados
    if (name === 'Dipirona 500 mg') {
      const opened = addDays(hoje, -5);
      const { lots: inStock } = (await productDetail(db, product.id, opened))!;
      const { id } = await openStockLot(
        ctx(opened),
        stockOpenInput.parse({ lotId: inStock[0]!.id, date: opened }),
      );
      await consumeStock(ctx(hoje), {
        productId: product.id,
        kind: 'USE',
        packages: 3,
        lotId: id,
        date: hoje,
        notes: null,
      });
    }
    // envase (D84): 2 pacotes de arroz viraram 5 garrafas PET há 4 meses; a conferência de 3 em 3 meses chegou
    if (name === 'Arroz branco') {
      const sealed = addDays(hoje, -120);
      const { lots: inStock } = (await productDetail(db, product.id, sealed))!;
      const pacotes = inStock.find((l) => l.packageName === 'pacote')!;
      await repackStock(
        ctx(sealed),
        stockRepackInput.parse({
          productId: product.id,
          sources: [{ lotId: pacotes.id, packages: 2 }],
          packages: '5',
          packageName: 'garrafa PET',
          contentText: '1,8',
          contentUnit: 'kg',
          locationId: despensa,
          sealDate: sealed,
          notes: 'com absorvedor de oxigênio',
        }),
      );
    }
  }
}

async function resetDatabase(hoje: ISODate) {
  const admin = postgres(dbUrl('postgres'), { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB_NAME} with (force)`);
  await admin.unsafe(`drop database if exists ${CENTRAL_DB_NAME} with (force)`);
  await admin.unsafe(`create database ${DB_NAME}`);
  await admin.unsafe(`create database ${CENTRAL_DB_NAME}`);
  await admin.end();
  const { db, client } = createDb(dbUrl(DB_NAME), { max: 1 });
  const { db: centralDb, client: centralClient } = createCentralDb(dbUrl(CENTRAL_DB_NAME), { max: 1 });
  try {
    await migrate(db, { migrationsFolder: 'drizzle' });
    await migrate(centralDb, { migrationsFolder: 'drizzle-central' });
    await populate(db, hoje);
    const seededUsers = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
    await centralDb.insert(households).values({
      id: FOUNDING_HOUSEHOLD_ID,
      dbName: DB_NAME,
      status: 'active',
      schemaVersion: EXPECTED_SCHEMA_VERSION,
    });
    for (const [idx, u] of seededUsers.entries()) {
      await centralDb.insert(accounts).values({
        id: u.id,
        email: u.email.toLowerCase(),
        name: u.name,
        passwordHash: u.passwordHash,
        totpSecret: u.totpSecret,
        totpEnabledAt: u.totpEnabledAt,
        sessionVersion: u.sessionVersion,
        createdAt: u.createdAt,
      });
      await centralDb.insert(memberships).values({
        accountId: u.id,
        householdId: FOUNDING_HOUSEHOLD_ID,
        role: idx === 0 ? 'titular' : 'conjuge',
        joinedAt: u.createdAt,
      });
    }
  } finally {
    await Promise.all([client.end(), centralClient.end()]);
  }
}

/** ids das telas de detalhe (uma de cada) */
async function detailIds() {
  const sql = postgres(dbUrl(DB_NAME), { max: 1 });
  const one = async (q: string) => ((await sql.unsafe(q))[0] as { id: string } | undefined)?.id;
  try {
    return {
      card: await one(`select id from credit_cards where name like 'Nubank%'`),
      invoice: await one(`select i.id from invoices i join credit_cards c on c.id = i.credit_card_id
        where c.name like 'Nubank%' and i.due_date >= current_date order by i.due_date limit 1`),
      // a fatura atual em aberto (D98/D99), com o adiantamento parcial do seed
      openInvoice: await one(`select i.id from invoices i join credit_cards c on c.id = i.credit_card_id
        where c.name like 'Nubank%' and i.closing_date > '${today()}' order by i.closing_date limit 1`),
      plan: await one(`select p.id from installment_plans p join transactions t on t.id = p.transaction_id
        where t.description like 'Notebook%'`),
      // do mês passado: existe em qualquer dia do mês (os do mês atual dependem de o dia já ter passado)
      entry: await one(`select id from transactions where description = 'Barbeiro'`),
      loan: await one(`select id from loans limit 1`),
      benefit: await one(`select id from benefit_cards limit 1`),
      template: await one(`select id from recurring_templates where description = 'Aluguel apartamento'`),
      batch: await one(`select id from import_batches order by created_at desc limit 1`),
      category: await one(`select id from categories where name = 'Mercado' and parent_id is null`),
      budget: await one(`select id from budgets where category_id is null`),
      stockProduct: await one(`select id from stock_products where name = 'Arroz branco'`),
      stockLot: await one(`select l.id from stock_lots l join stock_products p on p.id = l.product_id
        where p.name = 'Arroz branco' and l.origin = 'REPACK'`),
      stockMedicine: await one(`select id from stock_products where name = 'Dipirona 500 mg'`),
      stockOpened: await one(`select l.id from stock_lots l join stock_products p on p.id = l.product_id
        where p.name = 'Dipirona 500 mg' and l.origin = 'OPENED'`),
      stockCategory: await one(`select id from stock_categories where name = 'Alimentos'`),
    };
  } finally {
    await sql.end();
  }
}

// ───────────────────────────── servidor e capturas ─────────────────────────────

function startServer() {
  // o binário do next direto pelo node: sem shell no meio
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--port', String(PORT)], {
    stdio: 'ignore',
    env: {
      ...process.env,
      DATABASE_URL: dbUrl(DB_NAME),
      CENTRAL_DATABASE_URL: dbUrl(CENTRAL_DB_NAME),
      AUTH_SECRET,
      AUTH_URL: BASE,
      NEXT_DIST_DIR: '.next-shots',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
  return server;
}

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/login`)).ok) return;
    } catch {
      // ainda subindo
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('ui:shots: o next dev não respondeu em 2 minutos.');
}

/** o app recusa o mesmo código duas vezes no mesmo passo de 30 s: cada login espera um código novo */
let lastStep = -1;

async function login(page: Page) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(USER.email);
  await page.getByLabel('Senha').fill(USER.password);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByLabel('Código').waitFor({ timeout: 120_000 });
  while (totpStep(Date.now()) === lastStep) await page.waitForTimeout(1000);
  lastStep = totpStep(Date.now());
  await page.getByLabel('Código').fill(totpCode(TOTP, lastStep));
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('heading', { name: 'Início', exact: true }).waitFor({ timeout: 120_000 });
}

const MOBILE = { ...devices['iPhone 13'], viewport: { width: 375, height: 812 }, deviceScaleFactor: 1.6 };

/** celular (375, 390, 430), iPad retrato e paisagem (820×1180, 1180×820) e desktop (1280, 1440) */
const SIZES = [
  { tag: 'm', width: 375, height: 812, kind: 'phone' },
  { tag: 'm390', width: 390, height: 844, kind: 'phone' },
  { tag: 'm430', width: 430, height: 932, kind: 'phone' },
  { tag: 't820', width: 820, height: 1180, kind: 'tablet' },
  { tag: 't1180', width: 1180, height: 820, kind: 'tablet' },
  { tag: 'd', width: 1280, height: 800, kind: 'desktop' },
  { tag: 'd1440', width: 1440, height: 900, kind: 'desktop' },
] as const;
const ONLY = process.env.UI_SHOTS_SIZES?.split(',').map((w) => Number(w.trim()));
if (ONLY?.some((w) => !SIZES.some((s) => s.width === w)))
  throw new Error(`ui:shots: UI_SHOTS_SIZES aceita ${SIZES.map((s) => s.width).join(', ')}.`);

function contextOptions(size: (typeof SIZES)[number]) {
  const viewport = { width: size.width, height: size.height };
  if (size.kind === 'phone') return { ...devices['iPhone 13'], viewport, deviceScaleFactor: 1.6 };
  if (size.kind === 'tablet') return { ...devices['iPad Pro 11'], viewport, deviceScaleFactor: 1.25 };
  return { viewport };
}
/** altura de cada fatia das capturas longas do celular (cabe legível numa imagem) */
const SLICE = 1150;

/**
 * As capturas usam caret: 'initial': o padrão do Playwright põe caret-color nos campos e, se a foto sai antes da
 * hidratação, o React acusa um "hydration mismatch" que não existe no app.
 *
 * O selo do modo dev do Next ("N Issues") não é da tela: some das capturas. Os avisos que ele contaria (erros do
 * console e da página) vão para o log, ao lado da rota, para ninguém perdê-los.
 */
async function prepare(context: BrowserContext) {
  await context.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'nextjs-portal{display:none!important}';
      document.head.append(style);
    });
  });
  if (THEME) await context.addInitScript((t) => localStorage.setItem('finah-theme', t), THEME);
  if (HIDE) await context.addCookies([{ name: HIDE_VALUES_COOKIE, value: '1', url: BASE }]);
  const page = await context.newPage();
  const issues: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text().split('\n')[0]!.slice(0, 200));
  });
  page.on('pageerror', (e) => issues.push(e.message.split('\n')[0]!.slice(0, 200)));
  /** os avisos desde a última chamada, numa linha por aviso */
  const flush = () => issues.splice(0).map((i) => `      aviso: ${i}`);
  return { page, flush };
}

async function capture(browser: Browser, routes: [string, string][]) {
  for (const size of SIZES) {
    if (ONLY && !ONLY.includes(size.width)) continue;
    const { tag } = size;
    mkdirSync(`${OUT}/${tag}`, { recursive: true });
    const context = await browser.newContext({
      ...contextOptions(size),
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
    });
    const { page, flush } = await prepare(context);
    if (!filter || 'login'.includes(filter)) {
      // espera a página hidratar antes da captura
      await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
      await page.screenshot({ path: `${OUT}/${tag}/login.png`, caret: 'initial' });
    }
    await login(page);
    for (const line of flush()) console.log(`${tag.padEnd(5)} login${line}`);
    for (const [name, path] of routes) {
      if (filter && !name.includes(filter)) continue;
      const res = await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 120_000 });
      await AFTER_LOAD[name]?.(page);
      await page.waitForTimeout(300);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (size.kind !== 'phone') {
        await page.screenshot({ path: `${OUT}/${tag}/${name}.png`, fullPage: true, caret: 'initial' });
      } else {
        // a 1ª tela como o usuário vê (com a barra inferior); depois a página inteira em fatias, sem os fixos
        await page.screenshot({ path: `${OUT}/${tag}/${name}-0.png`, caret: 'initial' });
        await page.addStyleTag({ content: '.fixed{display:none!important}' });
        const height = await page.evaluate(() => document.documentElement.scrollHeight);
        for (let y = 0, k = 1; y < height; y += SLICE, k++)
          await page.screenshot({
            path: `${OUT}/${tag}/${name}-${k}.png`,
            fullPage: true,
            clip: { x: 0, y, width: size.width, height: Math.min(SLICE, height - y) },
            caret: 'initial',
          });
      }
      console.log(
        `${tag.padEnd(5)} ${name.padEnd(22)} ${res?.status()}${overflow > 0 ? `  ROLAGEM LATERAL ${overflow}px` : ''}`,
      );
      for (const line of flush()) console.log(line);
    }
    await context.close();
  }
}

/** estados que só aparecem com toque (painéis e diálogos); o filtro também vale para eles, pelo nome */
async function captureInteractions(browser: Browser, ids: Awaited<ReturnType<typeof detailIds>>) {
  mkdirSync(`${OUT}/i`, { recursive: true });
  const context = await browser.newContext({ ...MOBILE, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  const { page, flush } = await prepare(context);
  await login(page);
  const open = async (path: string, click: () => Promise<void>) => {
    await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 120_000 });
    await click();
  };
  const steps: [string, () => Promise<void>][] = [
    [
      'novo-lancamento-painel',
      () => open('/', () => page.getByRole('button', { name: 'Novo lançamento' }).click()),
    ],
    [
      'paguei',
      () =>
        open('/', () =>
          page
            .getByRole('button', { name: /Paguei|Recebi/ })
            .first()
            .click(),
        ),
    ],
    [
      'lancamentos-filtros',
      () => open('/lancamentos', () => page.getByRole('button', { name: 'Categoria' }).click()),
    ],
    [
      'categoria-painel',
      () => open('/lancamentos/novo', () => page.getByLabel('Categoria', { exact: true }).click()),
    ],
    [
      'pagar-parcelas',
      () =>
        open(`/emprestimos/${ids.loan}`, () =>
          page.getByRole('button', { name: /^Pagar \d+ parcela/ }).click(),
        ),
    ],
    [
      'excluir-confirmacao',
      () =>
        open(`/fixos/${ids.template}`, async () => {
          await page.getByRole('button', { name: 'Mais ações' }).click();
          await page.getByRole('button', { name: 'Excluir fixo' }).click();
        }),
    ],
  ];
  for (const [name, step] of steps) {
    if (filter && !name.includes(filter)) continue;
    await step();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/i/${name}.png`, caret: 'initial' });
    console.log(`i ${name}`);
    for (const line of flush()) console.log(line);
  }
  await context.close();
}

/** telas que precisam de um toque antes da captura, em todos os tamanhos (pelo nome da rota) */
const AFTER_LOAD: Record<string, (page: Page) => Promise<void>> = {
  // a lista de pendentes aberta no lugar: a partir de 1024px, ela não pode empurrar os Gastos do mês
  'inicio-pendentes-abertos': (page) =>
    page
      .getByRole('region', { name: 'Pendentes' })
      .getByRole('button', { name: /^Ver todos os \d+ pendentes/ })
      .click(),
};

async function main() {
  // o seed só roda com NODE_ENV development ou test (EDU-113); o `next dev` abaixo herda este valor
  Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'development' });
  const hoje = today();
  console.log(`ui:shots → ${OUT} (banco ${DB_NAME}, hoje ${hoje})`);
  await resetDatabase(hoje);
  const ids = await detailIds();
  if (!filter) rmSync(OUT, { recursive: true, force: true }); // com filtro, só substitui as telas filtradas

  const routes: [string, string][] = [
    ['inicio', '/'],
    ['inicio-pendentes-abertos', '/'],
    // fora do mês atual: o seletor de mês mostra "voltar para <mês>"
    ['inicio-mes-anterior', `/?mes=${toMonthParam(addMonths(monthStart(hoje), -1))}`],
    ['inicio-mes-futuro', `/?mes=${toMonthParam(addMonths(monthStart(hoje), 1))}`],
    ['lancamentos', '/lancamentos'],
    ['lancamento-novo', '/lancamentos/novo'],
    ['lancamento-detalhe', `/lancamentos/${ids.entry}`],
    // D-UI-8: lista e detalhe lado a lado (a partir de 1024px; abaixo, o detalhe no lugar da lista)
    ['lancamentos-painel', `/lancamentos?detalhe=${ids.entry}`],
    ['lancamentos-importar', '/lancamentos/importar'],
    ['mais', '/mais'],
    ['cartoes', '/cartoes'],
    ['cartao', `/cartoes/${ids.card}`],
    ['cartao-novo', '/cartoes/novo'],
    ['cartao-em-andamento', `/cartoes/${ids.card}/em-andamento`],
    ['cartao-importar', `/cartoes/${ids.card}/importar`],
    ['importacao-revisao', `/importacoes/${ids.batch}`],
    ['fatura', `/cartoes/faturas/${ids.invoice}`],
    ['fatura-atual', `/cartoes/faturas/${ids.openInvoice}`],
    ['compra-parcelada', `/cartoes/compras/${ids.plan}`],
    ['fixos', '/fixos'],
    ['fixo-novo', '/fixos/novo'],
    ['fixo', `/fixos/${ids.template}`],
    ['conferencia', '/conta/conferencia'],
    ['emprestimos', '/emprestimos'],
    ['emprestimo-novo', '/emprestimos/novo'],
    ['emprestimo', `/emprestimos/${ids.loan}`],
    ['beneficio', `/beneficios/${ids.benefit}`],
    ['beneficio-novo', '/beneficios/novo'],
    ['orcamentos', '/orcamentos'],
    ['orcamento', `/orcamentos/${ids.budget}`],
    ['relatorios', '/relatorios'],
    ['projecao', '/relatorios/projecao'],
    ['resumo-entrou', '/resumo/entrou'],
    ['resumo-saiu', '/resumo/saiu'],
    ['resumo-a-receber', '/resumo/a-receber'],
    ['resumo-a-pagar', '/resumo/a-pagar'],
    ['resumo-previsto', '/resumo/previsto'],
    ['ajustes', '/ajustes'],
    ['nao-encontrada', '/lancamentos/00000000-0000-0000-0000-000000000000'],
    ['categorias', '/categorias'],
    ['subcategorias', '/categorias/subcategorias'],
    ['categoria', `/categorias/${ids.category}`],
    ['categoria-nova', '/categorias/nova'],
    ['subcategoria-nova', `/categorias/subcategorias/nova?categoria=${ids.category}`],
    ['casa', '/casa'],
    ['casa-estoque', '/casa/estoque'],
    ['casa-estoque-categoria', `/casa/estoque?categoria=${ids.stockCategory}`],
    ['casa-produto', `/casa/produtos/${ids.stockProduct}`],
    ['casa-produto-editar', `/casa/produtos/${ids.stockProduct}/editar`],
    ['casa-produto-novo', '/casa/produtos/novo'],
    ['casa-entrada', `/casa/entrada?produto=${ids.stockProduct}`],
    ['casa-buscar', '/casa/buscar?q=arroz'],
    ['casa-lote', `/casa/lotes/${ids.stockLot}`],
    ['casa-remedio', `/casa/produtos/${ids.stockMedicine}`],
    ['casa-lote-aberto', `/casa/lotes/${ids.stockOpened}`],
    ['casa-etiquetas', `/casa/etiquetas?lote=${ids.stockLot}&inicio=2`],
    ['casa-rodizio', '/casa/rodizio'],
    ['casa-compras', '/casa/compras'],
    ['casa-pessoas', '/casa/pessoas'],
    ['casa-categorias', '/casa/categorias'],
    ['casa-locais', '/casa/locais'],
    ['casa-mais', '/casa/mais'],
  ];

  const server = startServer();
  // o navegador em pt-BR, para o campo de data sair dd/mm/aaaa: no Linux vale o LANG do processo (nem o locale do
  // contexto nem o --lang mudam o formato)
  const browser = await chromium.launch({
    env: { ...process.env, LANG: 'pt_BR.UTF-8', LANGUAGE: 'pt_BR:pt' },
  });
  try {
    await waitForServer();
    await capture(browser, routes);
    await captureInteractions(browser, ids);
  } finally {
    await browser.close();
    // o next dev abre processos filhos: no Windows, derruba a árvore inteira
    if (process.platform === 'win32')
      spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    else server.kill('SIGTERM');
  }
  console.log(`pronto: ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
