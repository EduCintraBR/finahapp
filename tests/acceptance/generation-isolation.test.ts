/**
 * EDU-33 (Leva 2 · A1), Postgres real (PGlite): o erro de um fixo ou de um crédito de benefício fica só naquele item,
 * uma falha geral nos fixos não impede os benefícios, e rodar de novo não duplica nada. Dados fictícios.
 * O erro é provocado por um gatilho de teste no banco (não é a duplicidade que o índice único já trata).
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { checkJobsStatus } from '@/server/ops-health';
import { createBenefitCard, generateBenefitCredits } from '@/server/benefits';
import type { ServiceCtx } from '@/server/context';
import { createTemplate, generateOccurrences } from '@/server/recurring';
import type { TemplateInput } from '@/server/schemas';
import { generateHousehold, type HouseholdGenerators, runGenerationJob } from '@/worker/jobs-status';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

// Fixos começam em outubro; criados em setembro, nada é gerado no cadastro.
const CREATED_ON = '2026-09-20';
const RUN_ON = '2026-10-30'; // 31/10/2026 é sábado: o último dia útil é 30/10, quando caem os créditos

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;
let dir = '';

const q = async <T>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;
const silent = { log: () => {}, error: () => {} };
/** Uma Família só, como era antes da EDU-85. */
const oneHousehold = (g: HouseholdGenerators) => async () => [
  { ok: true as const, value: await generateHousehold('00000000-0000-4000-8000-00000000000a', g, silent) },
];

const template = (description: string): TemplateInput => ({
  type: 'FIXED',
  direction: 'EXPENSE',
  description,
  categoryId: mercado,
  amount: 10_000,
  dayOfMonth: 10,
  paymentMethod: 'BOLETO',
  creditCardId: null,
  startMonth: '2026-10-01',
  endMonth: null,
  beneficiaryUserId: null,
});

/** Gatilho de teste: recusa a gravação dos itens "do meio" com um erro comum (não é violação de único). */
async function breakMiddleItems() {
  await pg.exec(`
    create function test_fail_middle() returns trigger language plpgsql as $$
    begin
      if new.description in ('Fixo B', 'Crédito Vale B') then raise exception 'falha de teste'; end if;
      return new;
    end $$;
    create trigger test_fail_middle before insert on transactions
      for each row execute function test_fail_middle();
  `);
}
const fixMiddleItems = () => pg.exec(`drop trigger test_fail_middle on transactions`);

const generatedFixos = () =>
  q<{ description: string }>(
    `select description from transactions where source = 'RECURRING' and deleted_at is null order by description`,
  );
const benefitCredits = () =>
  q<{ description: string }>(
    `select description from transactions where benefit_credit_month is not null and deleted_at is null
     order by description`,
  );

beforeEach(async () => {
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
  for (const d of ['Fixo A', 'Fixo B', 'Fixo C']) await createTemplate(ctx, template(d));
  await createBenefitCard(ctx, {
    name: 'Cartão Fictício',
    issuer: null,
    last4: null,
    creditRule: 'LAST_BUSINESS_DAY',
    creditDay: null,
    startMonth: '2026-10-01',
    wallets: ['Vale A', 'Vale B', 'Vale C'].map((name) => ({
      name,
      monthlyCredit: 5_000,
      openingBalance: 0,
    })),
  });
  dir = await mkdtemp(join(tmpdir(), 'finah-edu33-'));
});

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('o erro de um item não derruba os outros', () => {
  it('3 fixos, o do meio com erro: os outros 2 são gerados e failed é 1', async () => {
    expect(await generatedFixos()).toEqual([]); // nada gerado no cadastro
    await breakMiddleItems();
    expect(await generateOccurrences(db, RUN_ON)).toEqual({ created: 2, failed: 1 });
    expect((await generatedFixos()).map((r) => r.description)).toEqual(['Fixo A', 'Fixo C']);
  });

  it('3 carteiras de benefícios, a do meio com erro: os outros 2 créditos caem e failed é 1', async () => {
    await breakMiddleItems();
    expect(await generateBenefitCredits(db, RUN_ON)).toEqual({ created: 2, failed: 1 });
    expect((await benefitCredits()).map((r) => r.description)).toEqual(['Crédito Vale A', 'Crédito Vale C']);
  });
});

describe('no worker, fixos e benefícios são independentes', () => {
  it('fixos falham por inteiro e os benefícios ainda são gerados; o arquivo marca a falha', async () => {
    // falha geral: a tabela dos fixos some para o gerador (só neste banco de teste)
    await pg.exec(`alter table recurring_templates rename to recurring_templates_fora`);
    const statusFile = join(dir, 'worker-jobs.json');
    const status = await runGenerationJob({
      runAll: oneHousehold({
        recurring: () => generateOccurrences(db, RUN_ON),
        benefits: () => generateBenefitCredits(db, RUN_ON),
      }),
      statusFile,
      ...silent,
    });
    expect(status.recurring).toEqual({ ok: false, created: 0, failed: 1 });
    expect(status.benefits).toEqual({ ok: true, created: 3, failed: 0 });
    expect(await benefitCredits()).toHaveLength(3);
    expect(JSON.parse(await readFile(statusFile, 'utf8'))).toEqual(status);
    expect(await checkJobsStatus(statusFile)).toMatchObject({ ok: false, status: 'failed' });

    // volta ao normal: a próxima execução gera os fixos, não repete os créditos e o arquivo fica ok
    await pg.exec(`alter table recurring_templates_fora rename to recurring_templates`);
    const again = await runGenerationJob({
      runAll: oneHousehold({
        recurring: () => generateOccurrences(db, RUN_ON),
        benefits: () => generateBenefitCredits(db, RUN_ON),
      }),
      statusFile,
      ...silent,
    });
    expect(again.recurring).toEqual({ ok: true, created: 3, failed: 0 });
    expect(again.benefits).toEqual({ ok: true, created: 0, failed: 0 });
    expect(await checkJobsStatus(statusFile)).toMatchObject({ ok: true, status: 'ok' });
  });
});

describe('rodar de novo não duplica nada', () => {
  it('a segunda execução só gera o que falhou, e a terceira não gera nada', async () => {
    await breakMiddleItems();
    expect(await generateOccurrences(db, RUN_ON)).toEqual({ created: 2, failed: 1 });
    expect(await generateBenefitCredits(db, RUN_ON)).toEqual({ created: 2, failed: 1 });

    await fixMiddleItems();
    expect(await generateOccurrences(db, RUN_ON)).toEqual({ created: 1, failed: 0 });
    expect(await generateBenefitCredits(db, RUN_ON)).toEqual({ created: 1, failed: 0 });

    // as duas ao mesmo tempo (worker e app) também não duplicam
    await Promise.all([generateOccurrences(db, RUN_ON), generateOccurrences(db, RUN_ON)]);
    await Promise.all([generateBenefitCredits(db, RUN_ON), generateBenefitCredits(db, RUN_ON)]);
    expect(await generateOccurrences(db, RUN_ON)).toEqual({ created: 0, failed: 0 });
    expect(await generateBenefitCredits(db, RUN_ON)).toEqual({ created: 0, failed: 0 });
    expect((await generatedFixos()).map((r) => r.description)).toEqual(['Fixo A', 'Fixo B', 'Fixo C']);
    expect((await benefitCredits()).map((r) => r.description)).toEqual([
      'Crédito Vale A',
      'Crédito Vale B',
      'Crédito Vale C',
    ]);
  });
});
