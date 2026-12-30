/**
 * Recusa da D37 (a compra do arquivo cairia em outra fatura pela data): a mensagem diz a fatura de destino, o
 * fechamento usado e um caminho que funciona. Cada caminho sugerido é seguido até o fim. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { getBatchCandidates } from '@/db/queries/imports';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard, updateInvoiceDates } from '@/server/cards';
import { type ServiceCtx, UserError } from '@/server/context';
import { acceptMatch, createAllNew, createFromLine, importCardStatement } from '@/server/imports';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const enc = (s: string) => new TextEncoder().encode(s);

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let card: string;
let category: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;
const at = (today: string): ServiceCtx => ({ ...ctx, today });

/** Conteúdo de todas as tabelas: pega qualquer sobra de uma recusa. */
const dump = async () => {
  const out: Record<string, unknown[]> = {};
  for (const { t } of await q<{ t: string }>(
    `select tablename t from pg_tables where schemaname = 'public' order by 1`,
  ))
    out[t] = await q(`select to_jsonb(x)::text j from "${t}" x order by 1`);
  return out;
};

const csv = (date: string, title = 'Loja Exemplo') =>
  enc(`date,category,title,amount\n${date},x,${title},40.00`);
const ofx = (date: string) =>
  enc(
    'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:UTF-8\nCHARSET:NONE\n\n<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>BRL' +
      '<CCACCTFROM><ACCTID>x</CCACCTFROM><BANKTRANLIST><DTSTART>20261009<DTEND>20261109' +
      `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${date.replaceAll('-', '')}<TRNAMT>-40.00<FITID>f1<MEMO>Loja Exemplo</STMTTRN></BANKTRANLIST>` +
      '<LEDGERBAL><BALAMT>-40.00<DTASOF>20261109</LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
  );
/** Sempre a fatura de novembro: no cadastro (dia 9), compras de 09/10 a 08/11. */
const send = async (c: ServiceCtx, bytes: Uint8Array, format: 'CSV' | 'OFX' = 'CSV') => {
  const { batchId } = await importCardStatement(c, {
    cardId: card,
    fileName: `f.${format.toLowerCase()}`,
    bytes,
    ...(format === 'CSV' && { referenceMonth: '2026-11-01' }),
  });
  const [line] = await q<{ id: string }>(`select id from import_lines where batch_id = $1`, [batchId]);
  return { batchId, lineId: line!.id };
};

const create = (c: ServiceCtx, lineId: string, total: number | null = null) =>
  createFromLine(c, lineId, {
    description: 'Loja Exemplo',
    categoryId: category,
    beneficiaryUserId: null,
    total,
    paymentTarget: null,
  });
/** Recusa a linha, em lote e uma a uma, sem gravar nada; devolve o texto da lista e o da linha. */
const refusal = async (c: ServiceCtx, batchId: string, lineId: string) => {
  const before = await dump();
  const r = await createAllNew(c, batchId);
  expect(r).toMatchObject({ created: 0, skipped: [{ lineId }] });
  const err = await create(c, lineId).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UserError);
  expect(await dump()).toEqual(before);
  return { list: r.skipped[0]!.reason, line: (err as UserError).message };
};
const NEXT_IN_LIST =
  'cai na fatura de dezembro de 2026, não na de novembro de 2026; toque em "Criar lançamento" na linha para ver o que fazer';
const buy = (c: ServiceCtx, date: string, installments = 1) =>
  createCardPurchase(c, {
    cardId: card,
    amount: 4_000 * installments,
    installments,
    description: 'Lançada à mão',
    categoryId: category,
    date,
    beneficiaryUserId: null,
    notes: null,
  });
const conciliate = async (batchId: string, lineId: string) => {
  const found = (await getBatchCandidates(db, batchId))[lineId]!;
  expect(found).toHaveLength(1);
  await acceptMatch(ctx, lineId, found[0]!.id);
};
/** Fatura do item conciliado com a linha. */
const matchedMonth = async (lineId: string) =>
  (
    await q<{ ref: string }>(
      `select v.reference_month::text ref from import_lines l join invoice_items ii on ii.id = l.matched_invoice_item_id
       join invoices v on v.id = ii.invoice_id where l.id = $1`,
      [lineId],
    )
  )[0]?.ref;
const fixClosing = async (c: ServiceCtx, ref: string, closingDate: string) => {
  const [inv] = await q<{ id: string; due: string }>(
    `select id, due_date::text due from invoices where credit_card_id = $1 and reference_month = $2`,
    [card, ref],
  );
  await updateInvoiceDates(c, inv!.id, { closingDate, dueDate: inv!.due });
};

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
      SEED_OPENING_BALANCE_DATE: '2026-07-01',
    }),
  );
  const userId = (await q<{ id: string }>(`select id from users where name = 'Rodrigo'`))[0]!.id;
  category = (
    await q<{ id: string }>(`select id from categories where name = 'A classificar' and kind = 'EXPENSE'`)
  )[0]!.id;
  ctx = { db, userId, householdId: TEST_HOUSEHOLD_ID, today: '2026-11-12' }; // a fatura de novembro fechou em 09/11
  card = (
    await createCard(ctx, {
      name: 'Cartão Exemplo',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 430_000,
      closingDay: 9,
      dueDay: 16,
    })
  ).id;
});

describe('compra do arquivo que cairia na fatura seguinte', () => {
  it.each([
    ['CSV', csv],
    ['OFX', ofx],
  ] as const)('%s, fatura fechada: lançar à mão dentro do período e conciliar', async (format, file) => {
    const { batchId, lineId } = await send(ctx, file('2026-11-09'), format);
    const { list, line } = await refusal(ctx, batchId, lineId);
    expect(list).toBe(NEXT_IN_LIST);
    expect(line).toBe(
      'Pela data (09/11/2026), esta compra cai na fatura de dezembro de 2026, não na de novembro de 2026. ' +
        'No app, a fatura de novembro de 2026 fechou em 09/11/2026. Como ela já fechou, essa data não muda mais. ' +
        'Para a compra ficar em novembro de 2026, lance-a à mão neste cartão com a data 08/11/2026 ' +
        '(a compra fica com essa data no app, não com a real) e escolha-a nesta linha, ' +
        'em "Conciliar com um lançamento que já existe". Se ignorar a linha, a compra não entra no app.',
    );
    await expect(fixClosing(ctx, '2026-11-01', '2026-11-10')).rejects.toThrow('fatura aberta');
    await buy(ctx, '2026-11-08');
    await conciliate(batchId, lineId);
    expect(await matchedMonth(lineId)).toBe('2026-11-01');
  });

  it.each([
    ['CSV', csv],
    ['OFX', ofx],
  ] as const)('%s, fatura aberta: corrigir o fechamento e criar de novo', async (format, file) => {
    const open = at('2026-11-08');
    const { batchId, lineId } = await send(open, file('2026-11-09'), format);
    const { list, line } = await refusal(open, batchId, lineId);
    expect(list).toBe(NEXT_IN_LIST);
    expect(line).toBe(
      'Pela data (09/11/2026), esta compra cai na fatura de dezembro de 2026, não na de novembro de 2026. ' +
        'No app, a fatura de novembro de 2026 fecha em 09/11/2026. Se o banco fechou essa fatura em outro dia, ' +
        'abra-a em Cartões, toque em "O banco mudou as datas desta fatura?" e corrija o fechamento. ' +
        'Depois volte a esta linha e crie o lançamento.',
    );
    await fixClosing(open, '2026-11-01', '2026-11-10');
    expect(await createAllNew(open, batchId)).toMatchObject({ created: 1, skipped: [] });
    expect(await matchedMonth(lineId)).toBe('2026-11-01');
  });

  it('1ª parcela, criada uma a uma: o mesmo motivo e o mesmo caminho', async () => {
    const { batchId, lineId } = await send(ctx, csv('2026-11-09', 'Loja Exemplo - Parcela 1/3'));
    const before = await dump();
    await expect(create(ctx, lineId, 12_000)).rejects.toThrow(
      /fatura de dezembro de 2026.*com a data 08\/11\/2026/,
    );
    expect(await dump()).toEqual(before);
    await buy(ctx, '2026-11-08', 3);
    const first = (await getBatchCandidates(db, batchId))[lineId]!.find((c) => c.label.endsWith('(1/3)'))!;
    await acceptMatch(ctx, lineId, first.id);
    expect(await matchedMonth(lineId)).toBe('2026-11-01');
  });
});

describe('compra do arquivo que cairia na fatura anterior', () => {
  it('fatura anterior fechada: o fechamento citado é o dela, e a data sugerida é a primeira do período', async () => {
    const { batchId, lineId } = await send(ctx, csv('2026-10-08'));
    const { line: reason } = await refusal(ctx, batchId, lineId);
    // a fatura de outubro não existe no app: o fechamento vem da regra do cartão
    expect(reason).toBe(
      'Pela data (08/10/2026), esta compra cai na fatura de outubro de 2026, não na de novembro de 2026. ' +
        'Pela regra do cartão, a fatura de outubro de 2026 fechou em 09/10/2026. ' +
        'Como ela já fechou, essa data não muda mais. ' +
        'Para a compra ficar em novembro de 2026, lance-a à mão neste cartão com a data 09/10/2026 ' +
        '(a compra fica com essa data no app, não com a real) e escolha-a nesta linha, ' +
        'em "Conciliar com um lançamento que já existe". Se ignorar a linha, a compra não entra no app.',
    );
    await buy(ctx, '2026-10-09');
    await conciliate(batchId, lineId);
    expect(await matchedMonth(lineId)).toBe('2026-11-01');
  });

  it('fatura anterior aberta: manda corrigir o fechamento dela', async () => {
    const open = at('2026-10-08');
    await buy(open, '2026-09-20'); // a fatura de outubro já existe no app
    const { batchId, lineId } = await send(open, csv('2026-10-08'));
    const { line: reason } = await refusal(open, batchId, lineId);
    expect(reason).toContain('No app, a fatura de outubro de 2026 fecha em 09/10/2026');
    expect(reason).toContain('corrija o fechamento');
    await fixClosing(open, '2026-10-01', '2026-10-08');
    // a compra de setembro tem o mesmo valor, mas é de outra fatura: não vira sugestão
    expect(await createAllNew(open, batchId)).toMatchObject({ created: 1, skipped: [] });
    expect(await matchedMonth(lineId)).toBe('2026-11-01');
  });

  it('fatura anterior aberta que ainda não existe no app: não manda abrir uma fatura que não há', async () => {
    const open = at('2026-10-08');
    const { batchId, lineId } = await send(open, csv('2026-10-08'));
    const { line: reason } = await refusal(open, batchId, lineId);
    expect(reason).toContain('Pela regra do cartão, a fatura de outubro de 2026 fecha em 09/10/2026');
    expect(reason).toContain('lance-a à mão neste cartão com a data 09/10/2026');
    expect(reason).not.toMatch(/corrija o fechamento|já fechou/);
  });

  it('mais de uma fatura de distância: não sugere trocar a data nem o fechamento', async () => {
    const { batchId, lineId } = await send(ctx, csv('2026-08-20'));
    const { line: reason } = await refusal(ctx, batchId, lineId);
    expect(reason).toBe(
      'Pela data (20/08/2026), esta compra cai na fatura de setembro de 2026, não na de novembro de 2026. ' +
        'Pela regra do cartão, a fatura de setembro de 2026 fechou em 09/09/2026. ' +
        'Lance a compra à mão neste cartão, na data certa ' +
        '(ela fica na fatura de setembro de 2026), e escolha-a nesta linha, ' +
        'em "Conciliar com um lançamento que já existe". Se ignorar a linha, a compra não entra no app.',
    );
    await buy(ctx, '2026-08-20');
    await conciliate(batchId, lineId);
    expect(await matchedMonth(lineId)).toBe('2026-09-01');
  });
});

describe('compra do arquivo a mais de uma fatura depois', () => {
  it('não cita o fechamento da fatura do arquivo, que não explica o destino', async () => {
    const { batchId, lineId } = await send(ctx, csv('2027-02-20'));
    const { list, line: reason } = await refusal(ctx, batchId, lineId);
    expect(list).toBe(
      'cai na fatura de março de 2027, não na de novembro de 2026; toque em "Criar lançamento" na linha para ver o que fazer',
    );
    expect(reason).toBe(
      'Pela data (20/02/2027), esta compra cai na fatura de março de 2027, não na de novembro de 2026. ' +
        'Lance a compra à mão neste cartão, na data certa (ela fica na fatura de março de 2027), ' +
        'e escolha-a nesta linha, em "Conciliar com um lançamento que já existe". ' +
        'Se ignorar a linha, a compra não entra no app.',
    );
  });
});
