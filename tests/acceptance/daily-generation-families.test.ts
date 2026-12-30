/**
 * EDU-166, Postgres real (PGlite): com várias Famílias no mesmo processo, a geração diária de uma Família não pode
 * impedir a de outra no mesmo dia. Cada Família tem o próprio banco e um fixo. Dados fictícios, dia fixo.
 *
 * - Telas: `ensureOccurrencesOn` / `runOncePerDay` guardam o "já gerei hoje" por Família (EDU-85).
 * - Worker: `listWorkerHouseholds` + `forEachHousehold`, com o central em PGlite e `open`/`reload` injetados;
 *   `active` e `blocked` geram, `provisioning`, `deleting` e `deleted` não. Nenhuma conexão sai do processo.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { households } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { generateBenefitCredits } from '@/server/benefits';
import { invalidateDailyGeneration, runOncePerDay } from '@/server/daily-generation';
import { ensureOccurrencesOn } from '@/server/ensure-occurrences';
import { createTemplate, generateOccurrences } from '@/server/recurring';
import {
  forEachHousehold,
  listWorkerHouseholds,
  readWorkerHousehold,
  type WorkerPool,
} from '@/worker/household-dbs';
import { generateHousehold } from '@/worker/jobs-status';
import { freshCentralDb, freshDb } from './helpers';

const CREATED_ON = '2026-09-20'; // fixo começa em outubro: nada é gerado no cadastro
const DAY = '2026-10-15';
const FIXO_DAY = '2026-10-10';
/** URL fictícia: o `open` injetado nunca conecta. */
const BASE_URL = 'postgres://finah_app:senha-ficticia@db.invalid:5432/finah';
const silent = { log: () => {}, error: () => {} };

type Status = (typeof households.$inferInsert)['status'] & string;
type Family = { pg: PGlite; db: AnyDB; id: string; n: number; dbName: string };

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

async function family(n: number): Promise<Family> {
  const { pg, db } = await freshDb();
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: `Pessoa ${n}A`,
      SEED_USER1_EMAIL: `pessoa${n}a@example.com`,
      SEED_USER1_PASSWORD: `senha-ficticia-${n}a`,
      SEED_USER2_NAME: `Pessoa ${n}B`,
      SEED_USER2_EMAIL: `pessoa${n}b@example.com`,
      SEED_USER2_PASSWORD: `senha-ficticia-${n}b`,
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-09-01',
    }),
  );
  const q = async <T>(s: string) => (await pg.query<T>(s)).rows;
  const categoryId = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const userId = (await q<{ id: string }>(`select id from users where name = 'Pessoa ${n}A'`))[0]!.id;
  await createTemplate(
    { db, userId, householdId: id(n), today: CREATED_ON },
    {
      type: 'FIXED',
      direction: 'EXPENSE',
      description: `Fixo ${n}`,
      categoryId,
      amount: 10_000,
      dayOfMonth: 10,
      paymentMethod: 'BOLETO',
      creditCardId: null,
      startMonth: '2026-10-01',
      endMonth: null,
      beneficiaryUserId: null,
    },
  );
  return { pg, db, id: id(n), n, dbName: `hh_fict${n}` };
}

/** Fixos gerados no banco da Família (descrição e vencimento). */
const fixos = async (f: Family) =>
  (
    await f.pg.query<{ d: string }>(
      `select description || ' ' || due_date::text as d from transactions
       where source = 'RECURRING' and deleted_at is null order by 1`,
    )
  ).rows.map((r) => r.d);
const oneFixo = (f: Family) => [`Fixo ${f.n} ${FIXO_DAY}`];

/** O que `ensureOccurrencesOn` roda dentro da trava, devolvendo quantos itens falharam. */
const generate = async (db: AnyDB) =>
  (await generateOccurrences(db, DAY)).failed + (await generateBenefitCredits(db, DAY)).failed;

let a: Family;
let b: Family;

beforeEach(async () => {
  invalidateDailyGeneration(); // o Map vive no módulo: um caso não herda o dia feito de outro
  a = await family(1);
  b = await family(2);
});

describe('telas: "já gerei hoje" é por Família (EDU-166)', () => {
  it('A gera e depois B gera no mesmo dia: cada uma fica com o seu fixo', async () => {
    await ensureOccurrencesOn(a.db, DAY, a.id);
    await ensureOccurrencesOn(b.db, DAY, b.id);
    expect(await fixos(a)).toEqual(oneFixo(a));
    expect(await fixos(b)).toEqual(oneFixo(b));
  });

  it('A e B ao mesmo tempo: B roda a própria geração enquanto A está presa', async () => {
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => (releaseA = resolve));
    let aRuns = 0;
    let bRuns = 0;
    let bRanWhileAHeld = false;
    let aHeld = true;

    const pending = [
      runOncePerDay(a.id, DAY, async () => {
        aRuns++;
        await gateA; // só sai depois de B entrar
        return generate(a.db);
      }),
      runOncePerDay(b.id, DAY, async () => {
        bRuns++;
        bRanWhileAHeld = aHeld;
        return generate(b.db);
      }),
    ];
    // B já entrou (a chamada dele foi feita com A presa): agora A pode seguir.
    aHeld = false;
    releaseA();
    await Promise.all(pending);

    expect({ aRuns, bRuns, bRanWhileAHeld }).toEqual({ aRuns: 1, bRuns: 1, bRanWhileAHeld: true });
    expect(await fixos(a)).toEqual(oneFixo(a));
    expect(await fixos(b)).toEqual(oneFixo(b));
  });

  it('A e B ao mesmo tempo pela tela, e de novo no mesmo dia: 1 fixo em cada banco, nenhum duplicado', async () => {
    await Promise.all([ensureOccurrencesOn(a.db, DAY, a.id), ensureOccurrencesOn(b.db, DAY, b.id)]);
    invalidateDailyGeneration(); // força rodar de novo: quem impede duplicidade é o índice único
    await Promise.all([ensureOccurrencesOn(a.db, DAY, a.id), ensureOccurrencesOn(b.db, DAY, b.id)]);
    expect(await fixos(a)).toEqual(oneFixo(a));
    expect(await fixos(b)).toEqual(oneFixo(b));
  });
});

describe('worker: status da Família decide quem gera (EDU-166)', () => {
  let central: AnyCentralDB;
  let all: Family[];
  let byDbName: Map<string, Family>;
  let opened: string[];

  const open = (url: string): WorkerPool => {
    const dbName = new URL(url).pathname.slice(1);
    const f = byDbName.get(dbName);
    if (!f) throw new Error('banco fora do teste');
    opened.push(dbName);
    return { db: f.db, currentDatabase: async () => dbName, end: async () => {} };
  };
  const run = (db: AnyDB, householdId: string) =>
    generateHousehold(
      householdId,
      { recurring: () => generateOccurrences(db, DAY), benefits: () => generateBenefitCredits(db, DAY) },
      silent,
    );
  const reload = (householdId: string) => readWorkerHousehold(central, householdId);

  beforeEach(async () => {
    ({ db: central } = await freshCentralDb());
    all = [a, b, await family(3), await family(4), await family(5)];
    byDbName = new Map(all.map((f) => [f.dbName, f]));
    opened = [];
    const statuses: Status[] = ['active', 'blocked', 'provisioning', 'deleting', 'deleted'];
    for (const [i, f] of all.entries()) {
      await central.insert(households).values({
        id: f.id,
        dbName: f.dbName,
        status: statuses[i],
        schemaVersion: EXPECTED_SCHEMA_VERSION, // migrada: fora da manutenção
        createdAt: new Date(Date.UTC(2026, 8, 1 + i)),
      });
    }
  });

  const expectOnlyActiveAndBlocked = async () => {
    expect(opened).toEqual([a.dbName, b.dbName]);
    expect(await fixos(a)).toEqual(oneFixo(a)); // active
    expect(await fixos(b)).toEqual(oneFixo(b)); // blocked continua gerando
    for (const f of all.slice(2)) expect(await fixos(f)).toEqual([]); // provisioning, deleting, deleted
  };

  it('lista do central: active e blocked geram; provisioning, deleting e deleted não', async () => {
    const list = await listWorkerHouseholds(central);
    expect(list.map((h) => [h.householdId, h.status])).toEqual([
      [a.id, 'active'],
      [b.id, 'blocked'],
    ]);
    const results = await forEachHousehold({
      households: list,
      reload,
      baseUrl: BASE_URL,
      run,
      open,
      log: () => {},
    });
    expect(results.map((r) => [r.householdId, r.ok])).toEqual([
      [a.id, true],
      [b.id, true],
    ]);
    await expectOnlyActiveAndBlocked();
  });

  it('a releitura no central também barra provisioning, deleting e deleted', async () => {
    const results = await forEachHousehold({
      households: all.map((f) => ({ householdId: f.id })),
      reload,
      baseUrl: BASE_URL,
      run,
      open,
      log: () => {},
    });
    expect(results.map((r) => r.householdId)).toEqual([a.id, b.id]);
    await expectOnlyActiveAndBlocked();
  });
});
