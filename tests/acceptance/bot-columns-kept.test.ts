/**
 * EDU-19 (T3a, migração em duas fases): o schema.ts não conhece mais a tabela, os tipos e as duas colunas do bot
 * do Telegram, mas nada sai do banco. A versão anterior do app ainda lê e grava essas colunas, e a remoção
 * no banco é uma migração nova da EDU-39 (T3b). Dados fictícios.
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

describe('depois de migrar, o banco continua com tudo do bot (só a EDU-39 apaga)', () => {
  it('tabela, tipos e as duas colunas existem; categories.bot_aliases também', async () => {
    expect(await q(`select to_regclass('public.bot_messages')::text as t`)).toEqual([{ t: 'bot_messages' }]);
    const types = await q<{ typname: string }>(
      `select typname from pg_type where typname in ('bot_message_type', 'bot_message_status') order by typname`,
    );
    expect(types.map((t) => t.typname)).toEqual(['bot_message_status', 'bot_message_type']);
    const columns = await q<{ c: string }>(
      `select table_name || '.' || column_name as c from information_schema.columns
       where table_schema = 'public'
         and (table_name, column_name) in (('credit_cards', 'bot_aliases'), ('users', 'telegram_user_id'),
                                           ('categories', 'bot_aliases'))
       order by 1`,
    );
    expect(columns.map((r) => r.c)).toEqual([
      'categories.bot_aliases',
      'credit_cards.bot_aliases',
      'users.telegram_user_id',
    ]);
  });
});

describe('cartão sem a coluna do bot no código', () => {
  it('criar usa o valor padrão do banco; carregar e listar funcionam', async () => {
    const { id } = await createCard(ctx, cardInput());
    expect(await q(`select bot_aliases from credit_cards where id = $1`, [id])).toEqual([
      { bot_aliases: [] },
    ]);
    const card = await db.transaction((tx) => loadCard(tx, id));
    expect(card).not.toHaveProperty('botAliases');
    expect(card.name).toBe('Cartão Teste');
    const summaries = await listCardSummaries(db, ctx.today);
    expect(summaries.map((s) => s.card.name)).toContain('Cartão Teste');
  });

  it('editar não apaga o que a versão anterior gravou na coluna do bot', async () => {
    const { id } = await createCard(ctx, cardInput());
    await q(`update credit_cards set bot_aliases = '{roxinho}' where id = $1`, [id]);
    await updateCard(ctx, id, cardInput({ name: 'Cartão Editado', limitTotal: 400_000 }));
    expect(
      await q(`select name, limit_total_cents::int as l, bot_aliases from credit_cards where id = $1`, [id]),
    ).toEqual([{ name: 'Cartão Editado', l: 400_000, bot_aliases: ['roxinho'] }]);
  });

  it('usuário com o identificador antigo preenchido continua carregando', async () => {
    await q(`update users set telegram_user_id = 123 where id = $1`, [ctx.userId]);
    const [user] = await db.query.users.findMany({ where: (u, { eq }) => eq(u.id, ctx.userId) });
    expect(user).toBeDefined();
    expect(user).not.toHaveProperty('telegramUserId');
  });
});
