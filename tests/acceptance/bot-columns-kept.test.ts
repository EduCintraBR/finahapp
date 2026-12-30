/**
 * EDU-39 (T3b, 2ª fase): a migração 0013 tira do banco a tabela, os tipos e as duas colunas do bot do Telegram,
 * que o código deixou de usar na EDU-19 (T3a). O nome do arquivo é da 1ª fase. `categories.bot_aliases` fica: a
 * importação de extrato usa. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { listCardSummaries } from '@/db/queries/cards';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { createCard, loadCard, updateCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import type { CardInput } from '@/server/schemas';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

const cardInput = (over: Partial<CardInput> = {}): CardInput => ({
  name: 'Cartão Teste',
  issuer: 'Banco Fictício',
  last4: '0000',
  isAdditional: false,
  holderName: null,
  limitTotal: 300_000,
  closingDay: 5,
  dueDay: 12,
  ...over,
});

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Pessoa Um',
      SEED_USER1_EMAIL: 'um@example.com',
      SEED_USER1_PASSWORD: 'senha-ficticia-um',
      SEED_USER2_NAME: 'Pessoa Dois',
      SEED_USER2_EMAIL: 'dois@example.com',
      SEED_USER2_PASSWORD: 'senha-ficticia-dois',
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  const userId = (await q<{ id: string }>(`select id from users order by name limit 1`))[0]!.id;
  ctx = { db, userId, householdId: TEST_HOUSEHOLD_ID, today: '2026-10-17' };
});

describe('depois de migrar, o bot saiu do banco (EDU-39)', () => {
  it('a tabela, os dois tipos e as duas colunas sumiram; categories.bot_aliases e a origem BOT ficam', async () => {
    expect(await q(`select to_regclass('public.bot_messages')::text as t`)).toEqual([{ t: null }]);
    expect(
      await q(`select typname from pg_type where typname in ('bot_message_type', 'bot_message_status')`),
    ).toEqual([]);
    const columns = await q<{ c: string }>(
      `select table_name || '.' || column_name as c from information_schema.columns
       where table_schema = 'public'
         and (table_name, column_name) in (('credit_cards', 'bot_aliases'), ('users', 'telegram_user_id'),
                                           ('categories', 'bot_aliases'))
       order by 1`,
    );
    expect(columns.map((r) => r.c)).toEqual(['categories.bot_aliases']);
    expect(
      await q(`select 1 as ok from pg_enum e join pg_type t on t.oid = e.enumtypid
               where t.typname = 'entry_source' and e.enumlabel = 'BOT'`),
    ).toEqual([{ ok: 1 }]);
  });
});

describe('cartão e usuário sem as colunas do bot', () => {
  it('criar, carregar, listar e editar cartão funcionam', async () => {
    const { id } = await createCard(ctx, cardInput());
    const card = await db.transaction((tx) => loadCard(tx, id));
    expect(card.name).toBe('Cartão Teste');
    const summaries = await listCardSummaries(db, ctx.today);
    expect(summaries.map((s) => s.card.name)).toContain('Cartão Teste');
    await updateCard(ctx, id, cardInput({ name: 'Cartão Editado', limitTotal: 400_000 }));
    expect(await q(`select name, limit_total_cents::int as l from credit_cards where id = $1`, [id])).toEqual(
      [{ name: 'Cartão Editado', l: 400_000 }],
    );
  });

  it('usuário continua carregando', async () => {
    const [user] = await db.query.users.findMany({ where: (u, { eq }) => eq(u.id, ctx.userId) });
    expect(user?.id).toBe(ctx.userId);
  });
});
