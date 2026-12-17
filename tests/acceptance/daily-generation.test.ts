/**
 * EDU-36 (Leva 2 · A2a), Postgres real (PGlite): a geração das telas (`ensureOccurrences`) roda uma vez por dia,
 * só marca o dia sem falha e volta a gerar no mesmo dia depois de mudar o saldo inicial ou o cartão de
 * benefícios. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { updateOpeningBalance } from '@/server/account-settings';
import { createBenefitCard, updateBenefitCard } from '@/server/benefits';
import type { ServiceCtx } from '@/server/context';
import { invalidateDailyGeneration } from '@/server/daily-generation';
import { ensureOccurrencesOn } from '@/server/ensure-occurrences';
import { createTemplate } from '@/server/recurring';
import type { TemplateInput } from '@/server/schemas';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const CREATED_ON = '2026-09-20';
const DAY = '2026-10-15';
const NEXT_DAY = '2026-10-16';

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;

const q = async <T>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

const template = (description: string, startMonth = '2026-10-01'): TemplateInput => ({
  type: 'FIXED',
  direction: 'EXPENSE',
  description,
  categoryId: mercado,
  amount: 10_000,
  dayOfMonth: 10,
  paymentMethod: 'BOLETO',
  creditCardId: null,
  startMonth,
  endMonth: null,
  beneficiaryUserId: null,
});

const fixos = async () =>
  (
    await q<{ d: string }>(
      `select description || ' ' || due_date::text as d from transactions
       where source = 'RECURRING' and deleted_at is null order by 1`,
    )
  ).map((r) => r.d);
const credits = async () =>
  (
    await q<{ d: string }>(
      `select description || ' ' || benefit_credit_month::text as d from transactions
       where benefit_credit_month is not null and deleted_at is null order by 1`,
    )
  ).map((r) => r.d);

/** Banco que não pode ser tocado: qualquer acesso conta e falha. */
function untouchableDb() {
  const touched: string[] = [];
  const handle = new Proxy({} as AnyDB, {
    get(_t, prop) {
      touched.push(String(prop));
      throw new Error('o banco não devia ser consultado');
    },
  });
  return { handle, touched };
}

beforeEach(async () => {
  invalidateDailyGeneration(); // a trava fica na memória do módulo
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Pessoa Um',
      SEED_USER1_EMAIL: 'pessoa1@example.com',
      SEED_USER1_PASSWORD: 'senha-da-pessoa-um',
      SEED_USER2_NAME: 'Pessoa Dois',
      SEED_USER2_EMAIL: 'pessoa2@example.com',
      SEED_USER2_PASSWORD: 'senha-da-pessoa-dois',
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-09-01',
    }),
  );
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const userId = (await q<{ id: string }>(`select id from users where name = 'Pessoa Um'`))[0]!.id;
  ctx = { db, userId, householdId: TEST_HOUSEHOLD_ID, today: CREATED_ON };
  await createTemplate(ctx, template('Fixo Um')); // criado em setembro: nada gerado no cadastro
});

describe('uma vez por dia', () => {
  it('a segunda chamada no dia não consulta nem grava', async () => {
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await fixos()).toEqual(['Fixo Um 2026-10-10']);

    const none = untouchableDb();
    await ensureOccurrencesOn(none.handle, DAY, TEST_HOUSEHOLD_ID);
    expect(none.touched).toEqual([]);

    // um fixo novo gravado direto no banco (sem passar pela tela) só sai no dia seguinte
    await createTemplate(ctx, template('Fixo Dois'));
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await fixos()).toEqual(['Fixo Um 2026-10-10']);

    await ensureOccurrencesOn(db, NEXT_DAY, TEST_HOUSEHOLD_ID); // virou o dia
    expect(await fixos()).toEqual(['Fixo Dois 2026-10-10', 'Fixo Um 2026-10-10']);
  });

  it('execução com falha não trava o dia; a próxima tenta de novo', async () => {
    await pg.exec(`
      create function test_fail_um() returns trigger language plpgsql as $$
      begin
        if new.description = 'Fixo Um' then raise exception 'falha de teste'; end if;
        return new;
      end $$;
      create trigger test_fail_um before insert on transactions
        for each row execute function test_fail_um();
    `);
    const quiet = console.error;
    console.error = () => {};
    try {
      await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    } finally {
      console.error = quiet;
    }
    expect(await fixos()).toEqual([]);

    await pg.exec(`drop trigger test_fail_um on transactions`);
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await fixos()).toEqual(['Fixo Um 2026-10-10']);

    const none = untouchableDb();
    await ensureOccurrencesOn(none.handle, DAY, TEST_HOUSEHOLD_ID); // agora sem falha: o dia ficou marcado
    expect(none.touched).toEqual([]);
  });

  it('duas chamadas ao mesmo tempo não duplicam', async () => {
    await createBenefitCard(ctx, {
      name: 'Cartão Fictício',
      issuer: null,
      last4: null,
      creditRule: 'DAY_OF_MONTH',
      creditDay: 5,
      startMonth: '2026-10-01',
      wallets: [{ name: 'Vale', monthlyCredit: 5_000, openingBalance: 0 }],
    });
    await Promise.all([
      ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID),
      ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID),
    ]);
    expect(await fixos()).toEqual(['Fixo Um 2026-10-10']);
    expect(await credits()).toEqual(['Crédito Vale 2026-10-01']);
  });
});

describe('mudança que gera ocorrência antiga desmarca o dia', () => {
  it('recuar o saldo inicial gera os fixos dos meses novos no mesmo dia', async () => {
    await createTemplate(ctx, template('Fixo Antigo', '2026-08-01'));
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await fixos()).toEqual(['Fixo Antigo 2026-09-10', 'Fixo Antigo 2026-10-10', 'Fixo Um 2026-10-10']);

    await updateOpeningBalance({ ...ctx, today: DAY }, { amount: 100_000, date: '2026-08-01' });
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await fixos()).toEqual([
      'Fixo Antigo 2026-08-10',
      'Fixo Antigo 2026-09-10',
      'Fixo Antigo 2026-10-10',
      'Fixo Um 2026-10-10',
    ]);
  });

  it('mudar o dia do crédito do benefício gera o crédito que já caiu no mesmo dia', async () => {
    const { id } = await createBenefitCard(ctx, {
      name: 'Cartão Fictício',
      issuer: null,
      last4: null,
      creditRule: 'LAST_BUSINESS_DAY',
      creditDay: null,
      startMonth: '2026-10-01',
      wallets: [{ name: 'Vale', monthlyCredit: 5_000, openingBalance: 0 }],
    });
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID); // o crédito de outubro só cai em 30/10
    expect(await credits()).toEqual([]);

    const [wallet] = await q<{ id: string }>(`select id from benefit_wallets where benefit_card_id = $1`, [
      id,
    ]);
    await updateBenefitCard({ ...ctx, today: DAY }, id, {
      name: 'Cartão Fictício',
      issuer: null,
      last4: null,
      creditRule: 'DAY_OF_MONTH',
      creditDay: 5,
      wallets: [{ id: wallet!.id, monthlyCredit: 5_000 }],
    });
    await ensureOccurrencesOn(db, DAY, TEST_HOUSEHOLD_ID);
    expect(await credits()).toEqual(['Crédito Vale 2026-10-01']);
  });
});
