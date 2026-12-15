import { readFileSync } from 'node:fs';
import {
  type CasoAcao,
  chamarAcao,
  comparandoBancos,
  falhasDoSucesso,
  formularioCom,
  mesmaResposta,
  type Resposta,
  vestigios,
} from './arnes';
import { type Fixtura, ID_INEXISTENTE, type Mundo, tabelasAlteradas } from './familias';

const OFX = readFileSync('tests/fixtures/nubank-card.ofx');
const OFX_DA_CONTA = readFileSync('tests/fixtures/nubank-account.ofx');

const importacoes = (funcao: string) => `src/app/(app)/importacoes/actions.ts#${funcao}`;
const REVISAO = /^\/importacoes\/[0-9a-f-]{36}$/;
const REVISADA = ['audit_log', 'import_lines'];

// ─────────── enviar arquivo ───────────

/** O mesmo arquivo, byte a byte, nas duas Famílias. */
export const enviarFatura: CasoAcao = {
  nome: 'OFX',
  acao: importacoes('uploadStatementAction'),
  formulario: (f) =>
    formularioCom({ cardId: f.ids.cartaoLivre, file: new File([OFX], `ZZ${f.letra}-fatura.ofx`) }),
  semCampo: { referenceMonth: 'mês da fatura em CSV; não é id' },
  destino: REVISAO,
  muda: ['audit_log', 'import_batches', 'import_lines', 'invoices'],
};

const CSV_DA_FATURA = 'date,title,amount\n2026-10-18,Padaria,12.34\n2026-10-19,Farmacia,45.67\n';
const enviarFaturaCsv: CasoAcao = {
  ...enviarFatura,
  nome: 'CSV',
  formulario: (f) =>
    formularioCom({
      cardId: f.ids.cartaoLivre,
      referenceMonth: '2026-11',
      file: new File([CSV_DA_FATURA], `ZZ${f.letra}-fatura.csv`),
    }),
  semCampo: {},
};

const enviarExtrato: CasoAcao = {
  nome: 'OFX',
  acao: importacoes('uploadAccountStatementAction'),
  formulario: (f) => formularioCom({ file: new File([OFX_DA_CONTA], `ZZ${f.letra}-extrato.ofx`) }),
  semId: 'a conta é a principal da Família, e não vem do formulário',
  semCampo: { backfill: 'confirma lançamentos de antes do controle; não é id' },
  destino: REVISAO,
  muda: ['audit_log', 'import_batches', 'import_lines'],
};

const CSV_DA_CONTA =
  'Data,Valor,Identificador,Descrição\n18/10/2026,-12.34,zz-1,Padaria\n19/10/2026,45.67,zz-2,Reembolso\n';
const enviarExtratoCsv: CasoAcao = {
  ...enviarExtrato,
  nome: 'CSV',
  formulario: (f) => formularioCom({ file: new File([CSV_DA_CONTA], `ZZ${f.letra}-extrato.csv`) }),
};

export const ENVIOS = [enviarFatura, enviarFaturaCsv, enviarExtrato, enviarExtratoCsv];

/**
 * "Arquivo já importado" vale por Família: entra em B, entra em A mesmo depois de B, e a segunda vez em A é recusada.
 * Cada envio muda só o banco de quem enviou.
 */
export async function mesmoArquivoNasDuas(mundo: Mundo, envio: CasoAcao): Promise<string[]> {
  const { A, B } = mundo;
  await mundo.recriar('A');
  await mundo.recriar('B');
  const enviar = (f: Fixtura) => chamarAcao(f, B, envio.acao, envio.formulario(f));

  const falhas: string[] = [];
  const antes = await mundo.resumo();
  const emB = await enviar(B);
  const depois = await mundo.resumo();
  falhas.push(...falhasDoSucesso(emB, envio.destino).map((f) => `B primeiro: ${f}`));
  falhas.push(...vestigios(A, emB).map((v) => `B primeiro: marcador de A em ${v}`));
  if (tabelasAlteradas(antes.B, depois.B).join() !== envio.muda.join()) {
    falhas.push('B primeiro: o envio de B não mudou o banco de B como esperado');
  }
  if (tabelasAlteradas(antes.A, depois.A).length > 0)
    falhas.push('B primeiro: o envio de B mudou o banco de A');

  const emA = await comparandoBancos(mundo, envio, async () => {
    const resposta = await enviar(A);
    return [...falhasDoSucesso(resposta, envio.destino), ...vestigios(B, resposta)];
  });
  const deNovo = await comparandoBancos(mundo, {}, async () => {
    const { desfecho } = await enviar(A);
    const texto = JSON.stringify(desfecho);
    return texto.includes('Este arquivo já foi importado.') ? [] : [`devia recusar a repetição: ${texto}`];
  });
  falhas.push(...emA.map((f) => `A depois de B: ${f}`), ...deNovo.map((f) => `A de novo: ${f}`));
  await mundo.recriar('A');
  await mundo.recriar('B');
  return falhas;
}

// ─────────── revisar ───────────

const SO_NO_PAGAMENTO = 'só no pagamento de fatura: ver o outro caso';

/** Sem sugestão nenhuma, recalcular tem o que gravar. */
const semSugestoes = ({ comoSuper }: Mundo) =>
  comoSuper('A', async (sql) => {
    await sql`
      UPDATE import_lines SET suggested_invoice_item_id = NULL, suggested_transaction_id = NULL, match_score = NULL
    `;
  });

const recalcularFatura: CasoAcao = {
  nome: 'fatura',
  acao: importacoes('refreshSuggestionsAction'),
  formulario: (f) => formularioCom({ kind: 'CARD_STATEMENT', batchId: f.ids.faturaImportada }),
  preparo: semSugestoes,
  muda: ['import_lines'],
};
const recalcularExtrato: CasoAcao = {
  ...recalcularFatura,
  nome: 'extrato',
  formulario: (f) => formularioCom({ kind: 'BANK_STATEMENT', batchId: f.ids.extrato }),
};

/** Tudo do lote de uma vez. */
const ACOES_DO_LOTE: CasoAcao[] = [
  {
    acao: importacoes('acceptAllAction'),
    formulario: (f) => formularioCom({ batchId: f.ids.faturaImportada }),
    muda: REVISADA,
  },
  {
    acao: importacoes('createAllAction'),
    formulario: (f) => formularioCom({ batchId: f.ids.faturaImportada }),
    muda: [...REVISADA, 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: importacoes('acceptAllAccountAction'),
    formulario: (f) => formularioCom({ batchId: f.ids.extrato }),
    muda: REVISADA,
  },
  {
    acao: importacoes('createAllAccountAction'),
    formulario: (f) => formularioCom({ batchId: f.ids.extrato }),
    muda: [...REVISADA, 'transactions'],
  },
];

export const ACOES_DE_IMPORTACAO: CasoAcao[] = [
  ...ENVIOS,
  {
    nome: 'compra',
    acao: importacoes('acceptLineAction'),
    formulario: (f) => formularioCom({ id: f.ids.linhaDaFatura, candidateId: f.ids.itemNaFatura }),
    muda: REVISADA,
  },
  {
    nome: 'pagamento',
    acao: importacoes('acceptLineAction'),
    formulario: (f) => formularioCom({ id: f.ids.linhaDoPagamento, candidateId: f.ids.pagamento }),
    // O pagamento do fixture tem outro valor: para conciliar, tem que ser o da linha.
    preparo: ({ A, comoSuper }) =>
      comoSuper('A', async (sql) => {
        await sql`UPDATE transactions SET amount_cents = 5000 WHERE id = ${A.ids.pagamento}`;
      }),
    muda: REVISADA,
  },
  {
    acao: importacoes('ignoreLineAction'),
    formulario: (f) => formularioCom({ id: f.ids.linhaDaFaturaNova }),
    muda: REVISADA,
  },
  {
    acao: importacoes('createLineAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.linhaDaFaturaNova,
        description: `ZZ${f.letra}-novo-item`,
        categoryId: f.ids.categoria,
        beneficiaryUserId: f.ids.conjuge,
      }),
    idsDoEsquema: ['categoryId', 'beneficiaryUserId'],
    muda: [...REVISADA, 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: importacoes('acceptAccountLineAction'),
    formulario: (f) => formularioCom({ id: f.ids.linhaDoExtrato, candidateId: f.ids.debito }),
    muda: REVISADA,
  },
  {
    nome: 'gasto',
    acao: importacoes('createAccountLineAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.linhaDoExtratoNova,
        kind: 'EXPENSE',
        description: `ZZ${f.letra}-novo-item`,
        categoryId: f.ids.categoria,
        beneficiaryUserId: f.ids.conjuge,
      }),
    idsDoEsquema: ['categoryId', 'beneficiaryUserId', 'invoiceId'],
    semCampo: { invoiceId: SO_NO_PAGAMENTO },
    muda: [...REVISADA, 'transactions'],
  },
  {
    nome: 'pagamento de fatura',
    acao: importacoes('createAccountLineAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.linhaDoExtrato,
        kind: 'INVOICE_PAYMENT',
        description: `ZZ${f.letra}-novo-item`,
        invoiceId: f.ids.fatura,
      }),
    idsDoEsquema: ['invoiceId', 'categoryId', 'beneficiaryUserId'],
    semCampo: {
      categoryId: 'pagamento não tem categoria: ver o outro caso',
      beneficiaryUserId: 'pagamento não tem de quem é: ver o outro caso',
    },
    muda: [...REVISADA, 'transactions'],
  },
  {
    acao: importacoes('ignoreSelectedAction'),
    formulario: (f) =>
      formularioCom({ batchId: f.ids.extrato, mode: 'SELECTED', lineId: [f.ids.linhaDoExtratoNova] }),
    muda: REVISADA,
  },
  recalcularFatura,
  recalcularExtrato,
  ...ACOES_DO_LOTE,
];

/**
 * Lote que não existe, aqui, responde "nada a fazer" em vez de erro, e nada muda: a resposta exata de cada ação. O que
 * passar disso reprova. Aceito pelo CTO em 15/12: cada Família só consulta o próprio banco. Vale só para estas quatro, e
 * ação nova aqui pede nova decisão. Quando o app passar a recusar (EDU-146), a ação sai desta lista.
 */
export const NADA_A_FAZER: Record<string, unknown> = {
  [importacoes('acceptAllAction')]: 0,
  [importacoes('createAllAction')]: { created: 0, skipped: [] },
  [importacoes('acceptAllAccountAction')]: 0,
  [importacoes('createAllAccountAction')]: { created: 0, skipped: [] },
};

/**
 * A lista de linhas marcadas só filtra as pendentes do lote de A: linha de fora não dá erro, e não conta. `data` é
 * quantas o app ignora.
 */
export const LINHAS_DE_FORA = [
  { nome: 'SELECTED, com uma linha de A', mode: 'SELECTED', comLinhaDeA: true, data: 1, muda: REVISADA },
  {
    nome: 'EXCEPT, só a linha de fora',
    mode: 'EXCEPT',
    comLinhaDeA: false,
    data: 12, // todas as do extrato do fixture, e o lote fecha
    muda: [...REVISADA, 'import_batches'],
  },
];

/** Linha de B ou inexistente: a resposta é a mesma, o efeito em A é o declarado e nada de B aparece ou muda. */
export async function linhaDeForaNaoConta(
  mundo: Mundo,
  { mode, comLinhaDeA, data, muda }: (typeof LINHAS_DE_FORA)[number],
): Promise<string[]> {
  const { A, B } = mundo;
  const deB = B.ids.linhaDoExtratoNova;
  const esperado = JSON.stringify({ tipo: 'respondeu', valor: { ok: true, data } });
  const respostas: Resposta[] = [];
  const falhas: string[] = [];
  for (const deFora of [deB, ID_INEXISTENTE]) {
    await mundo.recriar('A');
    const lineId = comLinhaDeA ? [A.ids.linhaDoExtratoNova, deFora] : [deFora];
    const formulario = formularioCom({ batchId: A.ids.extrato, mode, lineId });
    falhas.push(
      ...(await comparandoBancos(mundo, { muda }, async () => {
        const resposta = await chamarAcao(A, B, importacoes('ignoreSelectedAction'), formulario);
        respostas.push(resposta);
        const veio = JSON.stringify(resposta.desfecho);
        return [
          ...vestigios(B, resposta, [deFora]).map((v) => `marcador de B em ${v}`),
          ...(veio === esperado ? [] : [`esperava ${esperado}, veio ${veio}`]),
        ];
      })),
    );
  }
  const [comB, comInexistente] = respostas as [Resposta, Resposta];
  if (!mesmaResposta(B, comB, deB, comInexistente)) {
    falhas.push('linha de B responde diferente de linha inexistente');
  }
  return falhas;
}

/** Depois de recalcular, toda sugestão de A aponta para uma linha de A, e nenhuma para uma de B. */
export async function sugestoesSoDeA(mundo: Mundo): Promise<string[]> {
  await mundo.recriar('A');
  await semSugestoes(mundo);
  const { A, B } = mundo;
  for (const caso of [recalcularFatura, recalcularExtrato]) {
    await chamarAcao(A, B, caso.acao, caso.formulario(A));
  }
  const sugeridos = await mundo.comoSuper(
    'A',
    (sql) => sql<{ id: string }[]>`
      SELECT coalesce(suggested_invoice_item_id, suggested_transaction_id) AS id FROM import_lines
       WHERE coalesce(suggested_invoice_item_id, suggested_transaction_id) IS NOT NULL
    `,
  );
  const achados = new Set(sugeridos.map(({ id }) => id));
  const deB = new Set<string>(Object.values(B.ids));
  return [
    ...[A.ids.itemNaFatura, A.ids.debito].filter((id) => !achados.has(id)).map((id) => `não sugeriu ${id}`),
    ...[...achados].filter((id) => deB.has(id)).map((id) => `sugeriu ${id}, de B`),
  ];
}
