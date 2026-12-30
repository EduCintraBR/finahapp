/**
 * Para onde as telas e ações do lançamento e do benefício voltam (EDU-208). Postgres real (PGlite); a página e as
 * ações rodam de verdade, só a sessão, o banco e a navegação do Next são trocados.
 */
import type { PGlite } from '@electric-sql/pglite';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteBenefitSpendAction, benefitSpendAction } from '@/app/(app)/beneficios/actions';
import EntryPage from '@/app/(app)/lancamentos/[id]/page';
import { removeEntryAction, saveEntryAction } from '@/app/(app)/lancamentos/actions';
import type { AnyDB } from '@/db/client';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { createBenefitCard, createBenefitSpend } from '@/server/benefits';
import type { ServiceCtx } from '@/server/context';
import { createEntry } from '@/server/entries';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

vi.mock('@/db/client', async (original) => ({
  ...(await original<typeof import('@/db/client')>()),
  getDb: () => db,
}));
vi.mock('@/server/session', () => ({
  getServiceCtx: async () => ctx,
  getPeople: async () => ({ active: [], left: [] }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

const TODAY = '2026-10-21';
const foraDoSite = ['/\\exemplo.invalid', '/\t/exemplo.invalid', '//exemplo.invalid'];

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;
let entryId: string;
let cardId: string;
let walletId: string;
let spendId: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

const version = async (id: string) =>
  String((await q<{ version: number }>(`select version from transactions where id = $1`, [id]))[0]!.version);

const entryForm = async (extra: Record<string, string>) =>
  form({
    id: entryId,
    version: await version(entryId),
    kind: 'EXPENSE',
    amount: '12,34',
    description: 'Padaria',
    categoryId: mercado,
    paymentMethod: 'PIX',
    date: TODAY,
    ...extra,
  });

const spendForm = async (extra: Record<string, string>) =>
  form({
    id: spendId,
    version: await version(spendId),
    walletId,
    amount: '20,00',
    description: 'Almoço',
    categoryId: mercado,
    date: TODAY,
    ...extra,
  });

/** O destino do `redirect` (ou `null` quando a ação não redirecionou). */
const destination = async (run: Promise<unknown>) => {
  try {
    await run;
    return null;
  } catch (e) {
    const m = /^redirect:(.*)$/s.exec((e as Error).message);
    if (!m) throw e;
    return m[1];
  }
};

const page = async (id: string, voltar?: string | string[]) =>
  renderToStaticMarkup(
    await EntryPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(voltar === undefined ? {} : { voltar }),
    } as PageProps<'/lancamentos/[id]'>),
  );

const backHref = (html: string) => /<a[^>]*href="([^"]*)"[^>]*>(?:(?!<\/a>).)*Voltar/s.exec(html)?.[1];

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Rodrigo',
      SEED_USER1_EMAIL: 'rodrigo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-rodrigo',
      SEED_USER2_NAME: 'Tatiane',
      SEED_USER2_EMAIL: 'tatiane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-tatiane',
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-09-01',
    }),
  );
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const userId = (await q<{ id: string }>(`select id from users where name = 'Rodrigo'`))[0]!.id;
  ctx = { db, userId, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
  ({ id: entryId } = await createEntry(ctx, {
    kind: 'EXPENSE',
    amount: 1234,
    description: 'Padaria',
    categoryId: mercado,
    paymentMethod: 'PIX',
    date: TODAY,
    beneficiaryUserId: null,
    notes: null,
  }));
  ({ id: cardId } = await createBenefitCard(ctx, {
    name: 'Benefício Empresa',
    issuer: 'Empresa',
    last4: null,
    creditRule: 'LAST_BUSINESS_DAY',
    creditDay: null,
    startMonth: '2026-10-01',
    wallets: [{ name: 'Refeição', monthlyCredit: 50_000, openingBalance: 30_000 }],
  }));
  walletId = (await q<{ id: string }>(`select id from benefit_wallets`))[0]!.id;
  ({ transactionId: spendId } = await createBenefitSpend(ctx, {
    walletId,
    amount: 2000,
    description: 'Almoço',
    categoryId: mercado,
    date: TODAY,
    beneficiaryUserId: null,
    notes: null,
  }));
});

describe('ações do lançamento', () => {
  it.each(foraDoSite)('edição usa a volta padrão quando o retorno não serve: %j', async (returnTo) => {
    expect(await destination(saveEntryAction(null, await entryForm({ returnTo })))).toBe('/lancamentos');
  });

  it('edição volta para o caminho do próprio site', async () => {
    const returnTo = `/lancamentos?mes=2026-11&detalhe=${entryId}`;
    expect(await destination(saveEntryAction(null, await entryForm({ returnTo })))).toBe(returnTo);
  });

  it('edição sem retorno volta para a lista', async () => {
    expect(await destination(saveEntryAction(null, await entryForm({})))).toBe('/lancamentos');
  });

  it.each(foraDoSite)('exclusão usa a volta padrão quando o retorno não serve: %j', async (returnTo) => {
    const fd = form({ id: entryId, version: await version(entryId), returnTo });
    expect(await destination(removeEntryAction(null, fd))).toBe('/lancamentos');
  });

  it('exclusão volta para o caminho do próprio site', async () => {
    const fd = form({ id: entryId, version: await version(entryId), returnTo: '/lancamentos?mes=2026-11' });
    expect(await destination(removeEntryAction(null, fd))).toBe('/lancamentos?mes=2026-11');
  });
});

describe('ações do gasto no benefício', () => {
  it.each(foraDoSite)('edição usa a volta padrão quando o retorno não serve: %j', async (returnTo) => {
    expect(await destination(benefitSpendAction(null, await spendForm({ returnTo })))).toBe(
      `/beneficios/${cardId}`,
    );
  });

  it('edição volta para o caminho do próprio site', async () => {
    const returnTo = `/beneficios/${cardId}`;
    expect(
      await destination(benefitSpendAction(null, await spendForm({ returnTo: `${returnTo}?x=1` }))),
    ).toBe(`${returnTo}?x=1`);
  });

  it.each(foraDoSite)('exclusão sem volta quando o retorno não serve: %j', async (returnTo) => {
    let result: unknown;
    const to = await destination(
      deleteBenefitSpendAction(null, form({ id: spendId, returnTo })).then((r) => (result = r)),
    );
    expect(to).toBeNull();
    expect(result).toEqual({ ok: true, data: null });
  });

  it('exclusão volta para o caminho do próprio site', async () => {
    expect(
      await destination(deleteBenefitSpendAction(null, form({ id: spendId, returnTo: '/lancamentos' }))),
    ).toBe('/lancamentos');
  });
});

describe('tela do lançamento', () => {
  it.each(foraDoSite)('usa a volta padrão quando o retorno não serve: %j', async (voltar) => {
    const html = await page(entryId, voltar);
    expect(html).not.toContain('exemplo.invalid');
    expect(backHref(html)).toBe('/lancamentos');
  });

  it.each(foraDoSite)(
    'gasto no benefício volta para o cartão quando o retorno não serve: %j',
    async (voltar) => {
      const html = await page(spendId, voltar);
      expect(html).not.toContain('exemplo.invalid');
      expect(backHref(html)).toBe(`/beneficios/${cardId}`);
    },
  );

  it('retorno repetido na query usa a volta padrão', async () => {
    expect(backHref(await page(entryId, ['/a', '/b']))).toBe('/lancamentos');
  });

  it('volta para o caminho do próprio site', async () => {
    const html = await page(entryId, '/lancamentos?mes=2026-11');
    expect(backHref(html)).toBe('/lancamentos?mes=2026-11');
  });
});
