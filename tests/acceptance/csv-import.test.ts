/**
 * Importação por CSV (Fase 5): extrato da conta e fatura do cartão do Nubank, no mesmo fluxo do OFX.
 * Postgres real (PGlite). Os CSVs são sintéticos, no formato descrito pelo adaptador.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ImportReviewPage from '@/app/(app)/importacoes/[batchId]/page';
import { uploadStatementAction } from '@/app/(app)/importacoes/actions';
import type { AnyDB } from '@/db/client';
import { getAccountBalance } from '@/db/queries/balance';
import { seed, seedConfigFromEnv } from '@/db/seed';
import {
  createAllNewAccountLines,
  importAccountStatement,
  previewAccountBackfill,
} from '@/server/account-imports';
import { createCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { createAllNew, ignoreLine, importCardStatement } from '@/server/imports';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

// A ação do formulário e a tela de revisão rodam de verdade; só a sessão, o banco e a navegação do Next são trocados.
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

const OCT = readFileSync(join(process.cwd(), 'tests/fixtures/nubank-account.ofx'));
const enc = (s: string) => new TextEncoder().encode(s);

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let accountId: string;
let nubank: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

/** A tela de revisão como o servidor a monta, só com o texto visível. */
const reviewText = async (batchId: string) => {
  const page = await ImportReviewPage({
    params: Promise.resolve({ batchId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(page)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
};

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Eduardo',
      SEED_USER1_EMAIL: 'eduardo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-eduardo',
      SEED_USER2_NAME: 'Viviane',
      SEED_USER2_EMAIL: 'viviane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-viviane',
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  accountId = (await q<{ id: string }>(`select id from bank_accounts`))[0]!.id;
  const userId = (await q<{ id: string }>(`select id from users where name = 'Eduardo'`))[0]!.id;
  ctx = { db, userId, householdId: TEST_HOUSEHOLD_ID, today: '2026-10-18' };
  nubank = (
    await createCard(ctx, {
      name: 'Nubank',
      issuer: 'Nubank',
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 430_000,
      closingDay: 9,
      dueDay: 16,
    })
  ).id;
});

describe('CSV do extrato da conta', () => {
  it('importa, guarda o formato e não duplica o que já veio pelo OFX (Identificador = FITID)', async () => {
    await importAccountStatement(ctx, { fileName: 'out.ofx', bytes: OCT });
    const csv = [
      'Data,Valor,Identificador,Descrição',
      // duas linhas que já vieram no OFX (mesmo identificador) e uma nova
      '01/10/2026,-67.81,10000000-0000-4000-8000-000000000001,Transferência enviada pelo Pix - RECEITA FEDERAL',
      '15/10/2026,-282.63,10000000-0000-4000-8000-000000000010,Pagamento de boleto efetuado - PLANO DE SAUDE EXEMPLO',
      '17/10/2026,-20.00,20000000-0000-4000-8000-0000000000aa,Compra no débito - PADARIA EXEMPLO',
    ].join('\n');
    const r = await importAccountStatement(ctx, { fileName: 'conta.csv', bytes: enc(csv) });
    expect(r).toMatchObject({ inserted: 1, skipped: 2 });
    const [b] = await q<{ format: string; period_start: string | null }>(
      `select format::text, period_start::text from import_batches where id = $1`,
      [r.batchId],
    );
    expect(b).toEqual({ format: 'CSV', period_start: null });
    expect(await reviewText(r.batchId)).toContain('1 linhas, 1 a revisar');
  });

  it('recuar o início com CSV: sem saldo no arquivo, parte do saldo atual e avisa que não dá para conferir', async () => {
    const csv = [
      'Data,Valor,Identificador,Descrição',
      '05/09/2026,5000.00,20000000-0000-4000-8000-000000000001,Transferência Recebida - EMPRESA TESTE',
      '10/09/2026,-1234.56,20000000-0000-4000-8000-000000000002,Compra no débito - MERCEARIA EXEMPLO',
      '20/09/2026,-765.44,20000000-0000-4000-8000-000000000003,Pagamento de boleto efetuado - PLANO DE SAUDE EXEMPLO',
      '28/09/2026,-2000.00,20000000-0000-4000-8000-000000000004,Transferência enviada pelo Pix - JOAO PROPRIETARIO',
    ].join('\n');
    const p = await previewAccountBackfill(ctx, { bytes: enc(csv) });
    expect(p!.plan).toMatchObject({
      method: 'CONTINUITY',
      newDate: '2026-09-05',
      newOpeningCents: 0, // 1.000,00 − (+5.000,00 −1.234,56 −765,44 −2.000,00)
      check: { status: 'UNVERIFIABLE' },
      blocking: false,
    });
    const { batchId } = await importAccountStatement(ctx, {
      fileName: 'set.csv',
      bytes: enc(csv),
      backfill: true,
    });
    expect(await createAllNewAccountLines(ctx, batchId)).toMatchObject({ created: 4, skipped: [] });
    // o saldo em 01/10 continua o de antes do recuo
    expect(await getAccountBalance(db, accountId, '2026-10-01')).toBe(100_000);
  });

  it('recusa CSV de cartão na tela da conta e CSV com valor inválido, dizendo a linha', async () => {
    await expect(
      importAccountStatement(ctx, {
        fileName: 'x.csv',
        bytes: enc('date,title,amount\n2026-10-10,Loja,1.00\n'),
      }),
    ).rejects.toThrow('parece ser de uma fatura de cartão');
    await expect(
      importAccountStatement(ctx, {
        fileName: 'x.csv',
        bytes: enc('Data,Valor,Descrição\n01/10/2026,abc,x\n'),
      }),
    ).rejects.toThrow(/Linha 2.*valor inválido/);
  });
});

describe('CSV da fatura do cartão', () => {
  const csv = [
    'date,category,title,amount',
    '2026-10-12,restaurante,iFood Delivery,36.13',
    '2026-10-20,saúde,Drogaria Exemplo,39.00',
    '2026-11-03,compras,Loja Exemplo,100.00',
  ].join('\n');

  it('pede o mês da fatura (o CSV não traz o período) e importa na fatura escolhida', async () => {
    await expect(
      importCardStatement(ctx, { cardId: nubank, fileName: 'f.csv', bytes: enc(csv) }),
    ).rejects.toThrow('O CSV não traz o período da fatura');
    const r = await importCardStatement(ctx, {
      cardId: nubank,
      fileName: 'f.csv',
      bytes: enc(csv),
      referenceMonth: '2026-11-01',
    });
    expect(r.inserted).toBe(3);
    const [b] = await q<{ format: string; ref: string; period_end: string }>(
      `select b.format::text, v.reference_month::text ref, b.period_end::text from import_batches b join invoices v on v.id = b.invoice_id where b.id = $1`,
      [r.batchId],
    );
    expect(b).toEqual({ format: 'CSV', ref: '2026-11-01', period_end: '2026-11-09' }); // fecha dia 9

    expect(await createAllNew(ctx, r.batchId)).toMatchObject({ created: 3, skipped: [] });
    const [t] = await q<{ total: string }>(
      `select sum(ii.amount_cents)::text total from invoice_items ii join invoices v on v.id = ii.invoice_id where v.reference_month = '2026-11-01'`,
    );
    expect(t!.total).toBe(String(3_613 + 3_900 + 10_000));
  });

  const upload = (referenceMonth: string) => {
    const fd = new FormData();
    fd.set('cardId', nubank);
    fd.set('file', new File([csv], 'fatura.csv', { type: 'text/csv' }));
    fd.set('referenceMonth', referenceMonth);
    return uploadStatementAction(null, fd);
  };

  it('pelo formulário, o mês escolhido ("AAAA-MM") chega à importação', async () => {
    await expect(upload('2026-11')).rejects.toThrow(/^redirect:\/importacoes\//);
    expect(
      await q(
        `select v.reference_month::text ref, count(l.id)::int lines from import_batches b join invoices v on v.id = b.invoice_id join import_lines l on l.batch_id = b.id group by 1`,
      ),
    ).toEqual([{ ref: '2026-11-01', lines: 3 }]);
  });

  it('a revisão abre sem o período do arquivo, mostra o mês da fatura e vai até o fim', async () => {
    const { batchId } = await importCardStatement(ctx, {
      cardId: nubank,
      fileName: 'f.csv',
      bytes: enc(csv),
      referenceMonth: '2026-11-01',
    });
    const before = await reviewText(batchId);
    expect(before).toContain('Mês da fatura: novembro de 2026, 3 linhas, 3 a revisar');
    expect(before).not.toContain('Período');

    const lines = await q<{ id: string }>(
      `select id from import_lines where batch_id = $1 order by line_date`,
      [batchId],
    );
    await ignoreLine(ctx, lines[0]!.id);
    expect(await reviewText(batchId)).toContain('3 linhas, 2 a revisar');
    expect(await createAllNew(ctx, batchId)).toMatchObject({ created: 2, skipped: [] });
    expect(await reviewText(batchId)).toContain('3 linhas, 0 a revisar');
    expect(
      await q(
        `select v.reference_month::text ref, sum(ii.amount_cents)::int total from invoice_items ii join invoices v on v.id = ii.invoice_id group by 1`,
      ),
    ).toEqual([{ ref: '2026-11-01', total: 13_900 }]);
  });

  it('com o período no arquivo (OFX), a revisão continua mostrando o período', async () => {
    const { batchId } = await importCardStatement(ctx, {
      cardId: nubank,
      fileName: 'f.ofx',
      bytes: readFileSync(join(process.cwd(), 'tests/fixtures/nubank-card.ofx')),
    });
    expect(await reviewText(batchId)).toMatch(
      /Período \d{2}\/\d{2}\/\d{4} a \d{2}\/\d{2}\/\d{4}, \d+ linhas/,
    );
  });

  it.each(['', '2026-13'])(
    'pelo formulário, sem um mês válido (%j) pede o mês e não grava nada',
    async (month) => {
      expect(await upload(month)).toMatchObject({
        ok: false,
        error: expect.stringContaining('escolha o mês da fatura'),
      });
      expect(await q(`select id from import_batches`)).toEqual([]);
    },
  );

  it('reimportar o mesmo CSV é bloqueado; um CSV que se sobrepõe só traz as linhas novas', async () => {
    const opts = { cardId: nubank, referenceMonth: '2026-11-01' as const };
    await importCardStatement(ctx, { ...opts, fileName: 'f.csv', bytes: enc(csv) });
    await expect(importCardStatement(ctx, { ...opts, fileName: 'f.csv', bytes: enc(csv) })).rejects.toThrow(
      'já foi importado',
    );
    const more = `${csv}\n2026-11-05,lazer,Cinema Exemplo,50.00`;
    const r = await importCardStatement(ctx, { ...opts, fileName: 'f2.csv', bytes: enc(more) });
    expect(r).toMatchObject({ inserted: 1, skipped: 3 });
  });

  it('recusa o CSV do extrato da conta no cartão (os sinais sairiam invertidos)', async () => {
    await expect(
      importCardStatement(ctx, {
        cardId: nubank,
        fileName: 'x.csv',
        bytes: enc('Data,Valor,Identificador,Descrição\n01/10/2026,-1.00,abc,x\n'),
        referenceMonth: '2026-11-01',
      }),
    ).rejects.toThrow('parece ser do extrato da conta');
  });
});
