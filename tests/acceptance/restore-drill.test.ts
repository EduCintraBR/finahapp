import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAccountBalance } from '@/db/queries/balance';
import { bankAccounts, benefitCards, benefitWallets, categories, transactions, users } from '@/db/schema';
import type { Tx } from '@/server/context';
import { walletBalance } from '@/server/wallet-balance';
import { freshDb } from './helpers';

// O ensaio de restauração (EDU-38) confere saldos em SQL puro: precisa dar o mesmo número que o app.
describe('docker/backup/saldos.sql usa a regra de saldo do app', () => {
  it('conta e carteira batem com getAccountBalance e walletBalance', async () => {
    const { pg, db } = await freshDb();
    const day = '2026-03-10';
    const [user] = await db
      .insert(users)
      .values({ name: 'Teste', email: 't@teste.dev', passwordHash: 'x' })
      .returning();
    const [account] = await db
      .insert(bankAccounts)
      .values({ name: 'Conta', openingBalanceCents: 1000, openingBalanceDate: '2026-01-01' })
      .returning();
    const [category] = await db.insert(categories).values({ name: 'Ensaio', kind: 'EXPENSE' }).returning();
    const [card] = await db
      .insert(benefitCards)
      .values({ name: 'Vale', startMonth: '2026-01-01', createdByUserId: user!.id })
      .returning();
    const [wallet] = await db
      .insert(benefitWallets)
      .values({ benefitCardId: card!.id, name: 'Refeição', monthlyCreditCents: 500 })
      .returning();

    const base = {
      description: 'x',
      categoryId: category!.id,
      createdByUserId: user!.id,
      transactionDate: day,
      postedDate: day,
      dueDate: day,
    };
    const cash = { ...base, bankAccountId: account!.id, paymentMethod: 'PIX' as const };
    const benefit = { ...base, benefitWalletId: wallet!.id, paymentMethod: 'BENEFIT_CARD' as const };
    await db.insert(transactions).values([
      { ...cash, kind: 'INCOME', amountCents: 5000 },
      { ...cash, kind: 'EXPENSE', amountCents: 700 },
      { ...cash, kind: 'ADJUSTMENT_IN', amountCents: 30 },
      { ...cash, kind: 'ADJUSTMENT_OUT', amountCents: 4 },
      { ...cash, kind: 'EXPENSE', amountCents: 111, status: 'PENDING' },
      { ...cash, kind: 'EXPENSE', amountCents: 222, deletedAt: new Date() },
      { ...cash, kind: 'INCOME', amountCents: 333, postedDate: '2026-04-01' }, // depois do corte
      { ...benefit, kind: 'INCOME', amountCents: 500 },
      { ...benefit, kind: 'EXPENSE', amountCents: 120 },
      { ...benefit, kind: 'EXPENSE', amountCents: 50, status: 'PENDING' },
    ]);

    await pg.query("select set_config('finah.data_corte', $1, false)", [day]);
    const sqlFile = readFileSync(join(process.cwd(), 'docker/backup/saldos.sql'), 'utf8');
    const { rows } = await pg.query<Record<string, string>>(sqlFile);
    const lines = rows.map((r) => Object.values(r)[0]).sort();

    const accountBalance = await getAccountBalance(db, account!.id, day);
    const walletValue = await walletBalance(db as unknown as Tx, wallet!.id);
    expect([accountBalance, walletValue]).toEqual([5326, 380]);
    expect(lines).toEqual([
      `carteira ${wallet!.id} ${walletValue}`,
      `conta ${account!.id} ${accountBalance}`,
    ]);
  });
});
