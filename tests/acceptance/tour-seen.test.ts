/**
 * Tour guiado (EDU-162): users.tour_visto_em no banco da Família, contra Postgres real (PGlite). Nulo = ainda não viu.
 * Migração, seed, ação "marcar visto" e a versão anterior do app com a coluna presente. Dados fictícios.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyDB } from '@/db/client';
import * as schema from '@/db/schema';
import { users } from '@/db/schema';
import { seed, seedConfigFromEnv } from '@/db/seed';
import type { ServiceCtx } from '@/server/context';
import { markTourSeen, tourPending } from '@/server/tour';
import { markTourSeenAction } from '@/app/(app)/(inicio)/actions';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

// A ação roda de verdade; só a sessão é trocada. A pessoa vem do contexto da sessão, nunca de argumento.
let sessionCtx: () => Promise<ServiceCtx>;
vi.mock('@/server/session', () => ({ getServiceCtx: () => sessionCtx() }));

const MIGRATIONS_DIR = join(process.cwd(), 'drizzle');
const TOUR_MIGRATION = 'provisorio_tour_visto_em.sql';

async function applyFiles(pg: PGlite, files: string[]) {
  for (const f of files) {
    for (const stmt of readFileSync(join(MIGRATIONS_DIR, f), 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) await pg.exec(stmt);
    }
  }
}

const sqlFiles = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

const env = {
  SEED_USER1_NAME: 'Pessoa Um',
  SEED_USER1_EMAIL: 'um@example.com',
  SEED_USER1_PASSWORD: 'senha-ficticia-um',
  SEED_USER2_NAME: 'Pessoa Dois',
  SEED_USER2_EMAIL: 'dois@example.com',
  SEED_USER2_PASSWORD: 'senha-ficticia-dois',
  SEED_OPENING_BALANCE: '1.000,00',
  SEED_OPENING_BALANCE_DATE: '2026-10-01',
};

let pg: PGlite;
let db: AnyDB;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;
const seenAt = async (id: string) =>
  (await q<{ t: string | null }>(`select tour_visto_em::text t from users where id = $1`, [id]))[0]?.t;
const newPerson = async (d: AnyDB, name: string, email: string) =>
  (await d.insert(users).values({ name, email, passwordHash: 'x' }).returning())[0]!.id;
const ctxFor = (d: AnyDB, userId: string): ServiceCtx => ({
  db: d,
  userId,
  householdId: TEST_HOUSEHOLD_ID,
  today: '2026-12-17',
});

/** Todas as linhas de todas as tabelas do banco, como texto: para provar o que mudou e o que não mudou. */
async function dumpAll(p: PGlite): Promise<Record<string, string[]>> {
  const tables = (
    await p.query<{ t: string }>(
      `select tablename t from pg_tables where schemaname = 'public' order by tablename`,
    )
  ).rows.map((r) => r.t);
  const out: Record<string, string[]> = {};
  for (const t of tables) {
    out[t] = (await p.query<{ r: string }>(`select to_jsonb(x)::text r from "${t}" x order by 1`)).rows.map(
      (r) => r.r,
    );
  }
  return out;
}

describe('migração da coluna', () => {
  it('quem já existia nasce "visto"; pessoa criada depois nasce nula', async () => {
    const files = sqlFiles();
    expect(files).toContain(TOUR_MIGRATION);
    pg = new PGlite();
    await applyFiles(
      pg,
      files.filter((f) => f !== TOUR_MIGRATION),
    );
    await pg.exec(
      `insert into users (name, email, password_hash) values ('Antiga Um', 'a1@example.com', 'x'), ('Antiga Dois', 'a2@example.com', 'x')`,
    );
    await applyFiles(pg, [TOUR_MIGRATION]);
    expect(await q(`select count(*)::int n from users where tour_visto_em is null`)).toEqual([{ n: 0 }]);

    await pg.exec(`insert into users (name, email, password_hash) values ('Nova', 'n@example.com', 'x')`);
    expect(await q(`select name from users where tour_visto_em is null`)).toEqual([{ name: 'Nova' }]);
  });

  it('coluna anulável, sem valor padrão; o passo que marca "visto" rodado de novo não muda nada', async () => {
    ({ pg, db } = await freshDb());
    expect(
      await q(
        `select is_nullable, column_default, data_type from information_schema.columns
         where table_name = 'users' and column_name = 'tour_visto_em'`,
      ),
    ).toEqual([{ is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' }]);

    await pg.exec(`insert into users (name, email, password_hash) values ('Pessoa', 'p@example.com', 'x')`);
    const update = readFileSync(join(MIGRATIONS_DIR, TOUR_MIGRATION), 'utf8').split(
      '--> statement-breakpoint',
    )[1]!;
    await pg.exec(update);
    const first = await q(`select tour_visto_em::text t from users`);
    await new Promise((r) => setTimeout(r, 5));
    await pg.exec(update);
    expect(await q(`select tour_visto_em::text t from users`)).toEqual(first);
  });
});

describe('seed', () => {
  beforeEach(async () => {
    ({ pg, db } = await freshDb());
  });

  it('as pessoas do seed nascem "visto"', async () => {
    await seed(db, seedConfigFromEnv(env));
    expect(await q(`select count(*)::int n from users where tour_visto_em is null`)).toEqual([{ n: 0 }]);
  });

  it('rodar o seed de novo volta a "visto" e mantém a data que já havia', async () => {
    await seed(db, seedConfigFromEnv(env));
    const [um] = await q<{ id: string }>(`select id from users where email = 'um@example.com'`);
    await pg.query(`update users set tour_visto_em = null where id = $1`, [um!.id]);
    const dois = await q(`select tour_visto_em::text t from users where email = 'dois@example.com'`);

    await seed(db, seedConfigFromEnv(env));
    expect(await seenAt(um!.id)).not.toBeNull();
    expect(await q(`select tour_visto_em::text t from users where email = 'dois@example.com'`)).toEqual(dois);
  });
});

describe('marcar visto', () => {
  let a: string;
  let b: string;

  beforeEach(async () => {
    ({ pg, db } = await freshDb());
    a = await newPerson(db, 'Pessoa A', 'a@example.com');
    b = await newPerson(db, 'Pessoa B', 'b@example.com');
  });

  it('grava só a pessoa da sessão; a outra pessoa da Família continua nula', async () => {
    expect(await tourPending(ctxFor(db, a))).toBe(true);
    await markTourSeen(ctxFor(db, a));
    expect(await seenAt(a)).not.toBeNull();
    expect(await seenAt(b)).toBeNull();
    expect(await tourPending(ctxFor(db, a))).toBe(false);
    expect(await tourPending(ctxFor(db, b))).toBe(true);
  });

  it('repetir não muda nada', async () => {
    await markTourSeen(ctxFor(db, a));
    const first = await seenAt(a);
    await new Promise((r) => setTimeout(r, 5));
    await markTourSeen(ctxFor(db, a));
    expect(await seenAt(a)).toBe(first);
  });

  it('a única mudança no banco da Família é users.tour_visto_em da própria pessoa', async () => {
    const before = await dumpAll(pg);
    await markTourSeen(ctxFor(db, a));
    const after = await dumpAll(pg);

    const changed = Object.keys(after).filter((t) => JSON.stringify(after[t]) !== JSON.stringify(before[t]));
    expect(changed).toEqual(['users']);
    const strip = (rows: string[]) =>
      rows.map((r) => {
        const { tour_visto_em: _t, ...rest } = JSON.parse(r) as Record<string, unknown>;
        return rest;
      });
    // updated_at também fica igual
    expect(strip(after.users!)).toEqual(strip(before.users!));
  });

  it('pessoa de outra Família não é tocada, nem com o mesmo id', async () => {
    const other = await freshDb();
    await other.pg.query(
      `insert into users (id, name, email, password_hash) values ($1, 'Outra Família', 'o@example.com', 'x')`,
      [a],
    );
    await markTourSeen(ctxFor(db, a));
    expect((await other.pg.query(`select tour_visto_em from users`)).rows).toEqual([{ tour_visto_em: null }]);
  });

  it('pessoa que não está nesta Família: nada muda e o tour não é mostrado', async () => {
    const stranger = '00000000-0000-4000-8000-0000000000ff';
    await markTourSeen(ctxFor(db, stranger));
    expect(await q(`select count(*)::int n from users where tour_visto_em is not null`)).toEqual([{ n: 0 }]);
    expect(await tourPending(ctxFor(db, stranger))).toBe(false);
  });
});

describe('ação markTourSeenAction', () => {
  let a: string;

  beforeEach(async () => {
    ({ pg, db } = await freshDb());
    a = await newPerson(db, 'Pessoa A', 'a@example.com');
    sessionCtx = async () => ctxFor(db, a);
  });

  it('marca a pessoa da sessão e devolve ok', async () => {
    expect(await markTourSeenAction()).toEqual({ ok: true, data: null });
    expect(await seenAt(a)).not.toBeNull();
  });

  it('falha ao gravar não lança: devolve erro e nada muda', async () => {
    const broken = {
      ...ctxFor(db, a),
      db: {
        execute: async () => {
          throw new Error('banco fora do ar (fictício)');
        },
      } as unknown as AnyDB,
    };
    sessionCtx = async () => broken;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await markTourSeenAction();
    err.mockRestore();
    expect(res.ok).toBe(false);
    expect(await seenAt(a)).toBeNull();
  });

  it('sessão expirada não lança: devolve erro', async () => {
    sessionCtx = async () => {
      const { UserError } = await import('@/server/context');
      throw new UserError('Sua sessão expirou. Entre de novo.');
    };
    expect(await markTourSeenAction()).toEqual({ ok: false, error: 'Sua sessão expirou. Entre de novo.' });
  });
});

describe('versão anterior do app com a coluna presente', () => {
  // `users` como o schema.ts era antes da EDU-162 (sem tour_visto_em). O Drizzle sempre lista as colunas,
  // então o código anterior lê, cria e altera pessoas sem saber da coluna nova.
  const oldUsers = pgTable('users', {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 80 }).notNull(),
    email: varchar('email', { length: 160 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    sessionVersion: integer('session_version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  });

  it('lê, cria e altera pessoas; pessoa criada por ele nasce nula e vê o tour uma vez', async () => {
    ({ pg, db } = await freshDb());
    const old = drizzle(pg, { schema: { ...schema, users: oldUsers } });
    await seed(db, seedConfigFromEnv(env));

    const all = await old.select().from(oldUsers);
    expect(all.map((u) => u.email).sort()).toEqual(['dois@example.com', 'um@example.com']);

    const [created] = await old
      .insert(oldUsers)
      .values({ name: 'Criada antes da troca', email: 'c@example.com', passwordHash: 'x' })
      .returning();
    await old
      .update(oldUsers)
      .set({ sessionVersion: sql`${oldUsers.sessionVersion} + 1` })
      .where(eq(oldUsers.email, 'um@example.com'));

    expect(await seenAt(created!.id)).toBeNull();
    expect(await tourPending(ctxFor(db, created!.id))).toBe(true);
    const [um] = await q<{ v: number; t: string | null }>(
      `select session_version v, tour_visto_em::text t from users where email = 'um@example.com'`,
    );
    expect(um!.v).toBe(2);
    expect(um!.t).not.toBeNull();
  });
});
