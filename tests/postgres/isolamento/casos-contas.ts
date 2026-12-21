import { MAX_BENEFIT_WALLETS } from '@/domain/benefits/credits';
import { type CasoAcao, formularioCom } from './arnes';
import { GERACAO } from './casos-cartoes';
import type { Fixtura, Mundo } from './familias';

/** Categorias, orçamentos, lançamentos, fixos, empréstimos, benefícios, saldo da conta, primeiros passos e tour. */

const ID = '[0-9a-f-]{36}';
const novo = (f: Fixtura, area: string) => `ZZ${f.letra}-novo-${area}`;

// ─────────── categorias ───────────

const categorias = (funcao: string) => `src/app/(app)/categorias/actions.ts#${funcao}`;
const MUDA_CATEGORIA = ['audit_log', 'categories'];

const CATEGORIAS: CasoAcao[] = [
  {
    acao: categorias('createCategoryAction'),
    formulario: (f) =>
      formularioCom({ kind: 'EXPENSE', name: novo(f, 'grupo'), icon: 'tag', aliases: novo(f, 'apelido') }),
    semId: 'categoria nova, sem mãe',
    semIdNoEsquema: 'nome, tipo, ícone e apelidos',
    destino: new RegExp(`^/categorias/${ID}$`),
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('createSubcategoryAction'),
    formulario: (f) =>
      formularioCom({ parentId: f.ids.categoria, name: novo(f, 'filha'), voltar: 'categoria' }),
    idsDoEsquema: ['parentId'],
    destino: new RegExp(`^/categorias/${ID}$`),
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('updateCategoryAction'),
    formulario: (f) => formularioCom({ id: f.ids.categoria, name: novo(f, 'nome') }),
    idsDoEsquema: ['id'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('updateSubcategoryAction'),
    formulario: (f) =>
      formularioCom({ id: f.ids.subcategoria, parentId: f.ids.categoriaLivre, name: novo(f, 'nome') }),
    idsDoEsquema: ['id', 'parentId'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('moveCategoryAction'),
    formulario: (f) => formularioCom({ id: f.ids.subcategoria, parentId: f.ids.categoriaLivre }),
    idsDoEsquema: ['id', 'parentId'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('quickCreateCategoryAction'),
    formulario: (f) =>
      formularioCom({ kind: 'EXPENSE', name: novo(f, 'rapida'), parentId: f.ids.categoria, icon: 'tag' }),
    argumentos: (fd) => [Object.fromEntries(fd)],
    idsDoEsquema: ['parentId'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('archiveCategoryAction'),
    formulario: (f) => formularioCom({ id: f.ids.categoriaLivre }),
    idsDoEsquema: ['id'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: categorias('restoreCategoryAction'),
    formulario: (f) => formularioCom({ id: f.ids.categoriaArquivada }),
    idsDoEsquema: ['id'],
    muda: MUDA_CATEGORIA,
  },
  {
    acao: 'src/app/(app)/relatorios/categoria/actions.ts#setCategoryAction',
    formulario: (f) =>
      formularioCom({ id: f.ids.gasto, version: '1', categoryId: f.ids.categoriaLivre, scope: 'THIS' }),
    idsDoEsquema: ['id', 'categoryId'],
    muda: ['audit_log', 'transactions'],
  },
];

// ─────────── orçamentos ───────────

const orcamentos = (funcao: string) => `src/app/(app)/orcamentos/actions.ts#${funcao}`;

const ORCAMENTOS: CasoAcao[] = [
  {
    acao: orcamentos('setBudgetAction'),
    formulario: (f) =>
      formularioCom({ categoryId: f.ids.categoriaLivre, amount: '55,00', fromMonth: '2026-10' }),
    idsDoEsquema: ['categoryId'],
    muda: ['audit_log', 'budget_amounts', 'budgets'],
  },
  {
    acao: orcamentos('stopBudgetAction'),
    formulario: (f) => formularioCom({ id: f.ids.orcamento, fromMonth: '2026-11' }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'budget_amounts'],
  },
];

// ─────────── lançamentos ───────────

const lancamentos = (funcao: string) => `src/app/(app)/lancamentos/actions.ts#${funcao}`;
const MUDA_LANCAMENTO = ['audit_log', 'transactions'];

const lancamento = (f: Fixtura) => ({
  kind: 'EXPENSE',
  amount: '12,34',
  description: novo(f, 'lancamento'),
  categoryId: f.ids.categoria,
  paymentMethod: 'PIX',
  date: '2026-10-19',
  beneficiaryUserId: f.ids.conjuge,
});

const LANCAMENTOS: CasoAcao[] = [
  {
    nome: 'novo',
    acao: lancamentos('saveEntryAction'),
    formulario: (f) => formularioCom(lancamento(f)),
    idsDoEsquema: ['categoryId', 'beneficiaryUserId'],
    semCampo: { id: 'só na edição: ver o outro caso' },
    destino: /^\/lancamentos$/,
    muda: MUDA_LANCAMENTO,
  },
  {
    nome: 'editar',
    acao: lancamentos('saveEntryAction'),
    formulario: (f) =>
      formularioCom({ ...lancamento(f), id: f.ids.gasto, version: '1', returnTo: '/lancamentos' }),
    idsDoEsquema: ['id', 'categoryId', 'beneficiaryUserId'],
    destino: /^\/lancamentos$/,
    muda: MUDA_LANCAMENTO,
  },
  {
    acao: lancamentos('removeEntryAction'),
    formulario: (f) => formularioCom({ id: f.ids.gasto, version: '1', returnTo: '/lancamentos' }),
    destino: /^\/lancamentos$/,
    muda: MUDA_LANCAMENTO,
  },
  {
    acao: lancamentos('confirmPaymentAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.boleto,
        version: '1',
        date: '2026-10-20',
        amount: '5,00',
        walletId: f.ids.carteira,
      }),
    idsDoEsquema: ['id', 'walletId'],
    muda: MUDA_LANCAMENTO,
  },
  {
    acao: lancamentos('revertPaymentAction'),
    formulario: (f) => formularioCom({ id: f.ids.gasto, version: '1' }),
    muda: MUDA_LANCAMENTO,
  },
];

// ─────────── fixos ───────────

const fixos = (funcao: string) => `src/app/(app)/fixos/actions.ts#${funcao}`;
const fixo = (f: Fixtura) => ({
  type: 'FIXED',
  description: novo(f, 'fixo'),
  categoryId: f.ids.categoria,
  amount: '23,45',
  dayOfMonth: '25',
  beneficiaryUserId: f.ids.conjuge,
});
const noCartao = (f: Fixtura) => ({ paymentMethod: 'CREDIT_CARD', creditCardId: f.ids.cartao });
/** Criar ou mudar um fixo gera as ocorrências de todos. */
const MUDA_FIXO = { muda: ['audit_log', 'recurring_templates'], podeMudar: GERACAO.slice(1) };

/**
 * EDU-107: a luz de A passa a ser do cônjuge, e ele sai da Família A. Só A e o central de A; `recriar('A')` desfaz.
 * B fica como está: o id da luz de B tem que ser recusado sem tocar em nada dela.
 */
async function conjugeSaiuComALuz({ A, comoSuper }: Mundo): Promise<void> {
  const saiu = await comoSuper('central', async (sql) => {
    const r = await sql`
      UPDATE memberships SET left_at = now()
       WHERE account_id = ${A.ids.conjuge} AND household_id = ${A.ids.familia}`;
    return r.count;
  });
  const luz = await comoSuper('A', async (sql) => {
    const r =
      await sql`UPDATE recurring_templates SET beneficiary_user_id = ${A.ids.conjuge} WHERE id = ${A.ids.luz}`;
    return r.count;
  });
  if (saiu !== 1 || luz !== 1) throw new Error('preparo de quem saiu não achou as linhas de A');
}

const FIXOS: CasoAcao[] = [
  {
    acao: fixos('createTemplateAction'),
    formulario: (f) =>
      formularioCom({ ...fixo(f), ...noCartao(f), direction: 'EXPENSE', startMonth: '2026-10' }),
    idsDoEsquema: ['categoryId', 'beneficiaryUserId', 'creditCardId'],
    destino: new RegExp(`^/fixos/${ID}$`),
    ...MUDA_FIXO,
  },
  {
    acao: fixos('changeFromAction'),
    formulario: (f) =>
      formularioCom({ ...fixo(f), ...noCartao(f), id: f.ids.assinatura, effectiveMonth: '2026-10' }),
    idsDoEsquema: ['id', 'categoryId', 'beneficiaryUserId', 'creditCardId'],
    ...MUDA_FIXO,
  },
  {
    acao: fixos('endTemplateAction'),
    formulario: (f) => formularioCom({ id: f.ids.luz, lastMonth: '2026-12' }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'recurring_templates'],
  },
  {
    acao: fixos('clearLeftPersonAction'),
    formulario: (f) => formularioCom({ id: f.ids.luz }),
    preparo: conjugeSaiuComALuz,
    muda: ['audit_log', 'recurring_templates'],
  },
  {
    acao: fixos('deleteTemplateAction'),
    formulario: (f) => formularioCom({ id: f.ids.luz }),
    destino: /^\/fixos$/,
    muda: ['audit_log', 'recurring_templates'],
  },
];

// ─────────── empréstimos ───────────

const emprestimos = (funcao: string) => `src/app/(app)/emprestimos/actions.ts#${funcao}`;

const EMPRESTIMOS: CasoAcao[] = [
  {
    acao: emprestimos('createLoanAction'),
    formulario: (f) =>
      formularioCom({
        name: novo(f, 'emprestimo'),
        lender: novo(f, 'credor'),
        principal: '30,00',
        total: '33,00',
        installments: '3',
        receivedDate: '2026-10-19',
        firstDueDate: '2026-11-19',
      }),
    semId: 'empréstimo novo não aponta para nada',
    semIdNoEsquema: 'nomes, valores e datas',
    destino: new RegExp(`^/emprestimos/${ID}$`),
    muda: ['audit_log', 'loans', 'transactions'],
  },
  {
    acao: emprestimos('payLoanAction'),
    formulario: (f) =>
      formularioCom({
        loanId: f.ids.emprestimo,
        installmentId: [f.ids.prestacao],
        paid: '5,70',
        date: '2026-10-20',
      }),
    semCampo: {
      fundingAmount: 'a conta tem saldo; não é id',
      fundingNote: 'a conta tem saldo; não é id',
    },
    muda: ['audit_log', 'transactions'],
  },
  {
    acao: emprestimos('deleteLoanAction'),
    formulario: (f) => formularioCom({ id: f.ids.emprestimo }),
    destino: /^\/emprestimos$/,
    muda: ['audit_log', 'loans', 'transactions'],
  },
];

// ─────────── benefícios ───────────

const beneficios = (funcao: string) => `src/app/(app)/beneficios/actions.ts#${funcao}`;
/** A tela manda uma linha por carteira, e a ação olha algumas a mais que o limite. */
const OUTRAS_CARTEIRAS = Object.fromEntries(
  Array.from({ length: MAX_BENEFIT_WALLETS + 4 }, (_, i) => [`w${i}name`, 'nome de carteira; não é id']),
);
const gastoNoVale = (f: Fixtura) => ({
  walletId: f.ids.carteira,
  amount: '3,21',
  description: novo(f, 'gasto-no-vale'),
  categoryId: f.ids.categoria,
  date: '2026-10-19',
  beneficiaryUserId: f.ids.conjuge,
});
const VOLTA_AO_VALE = new RegExp(`^/beneficios/${ID}$`);

const BENEFICIOS: CasoAcao[] = [
  {
    acao: beneficios('createBenefitCardAction'),
    formulario: (f) =>
      formularioCom({
        name: novo(f, 'vale'),
        issuer: '',
        last4: '',
        creditRule: 'DAY_OF_MONTH',
        creditDay: '5',
        startMonth: '2026-11',
        w0name: novo(f, 'carteira'),
        w0credit: '10,00',
        w0opening: '1,00',
      }),
    semCampo: {
      issuer: 'texto; não é id',
      last4: 'texto; não é id',
      ...OUTRAS_CARTEIRAS,
    },
    semId: 'cartão novo, com carteiras novas',
    destino: VOLTA_AO_VALE,
    muda: ['audit_log', 'benefit_cards', 'benefit_wallets', 'transactions'],
  },
  {
    acao: beneficios('updateBenefitCardAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.vale,
        name: novo(f, 'vale'),
        issuer: '',
        last4: '',
        creditRule: 'DAY_OF_MONTH',
        creditDay: '6',
        walletId: f.ids.carteira,
        walletCredit: '11,00',
      }),
    semCampo: { issuer: 'texto; não é id', last4: 'texto; não é id' },
    muda: ['audit_log', 'benefit_cards', 'benefit_wallets'],
  },
  {
    acao: beneficios('endBenefitCardAction'),
    formulario: (f) => formularioCom({ id: f.ids.vale, lastMonth: '2026-12' }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'benefit_cards'],
  },
  {
    nome: 'novo',
    acao: beneficios('benefitSpendAction'),
    formulario: (f) => formularioCom(gastoNoVale(f)),
    idsDoEsquema: ['walletId', 'categoryId', 'beneficiaryUserId'],
    semCampo: { id: 'só na edição: ver o outro caso' },
    destino: VOLTA_AO_VALE,
    muda: MUDA_LANCAMENTO,
  },
  {
    nome: 'editar',
    acao: beneficios('benefitSpendAction'),
    formulario: (f) =>
      formularioCom({ ...gastoNoVale(f), id: f.ids.mercado, version: '1', returnTo: '/beneficios' }),
    idsDoEsquema: ['id', 'walletId', 'categoryId', 'beneficiaryUserId'],
    destino: /^\/beneficios$/,
    muda: MUDA_LANCAMENTO,
  },
  {
    acao: beneficios('deleteBenefitSpendAction'),
    formulario: (f) => formularioCom({ id: f.ids.mercado, returnTo: '/beneficios' }),
    destino: /^\/beneficios$/,
    muda: MUDA_LANCAMENTO,
  },
];

// ─────────── saldo da conta ───────────

const conferencia = (funcao: string) => `src/app/(app)/conta/conferencia/actions.ts#${funcao}`;
const CONTA_UNICA = 'a conta é a principal da Família, e não vem do formulário';

const SALDO: CasoAcao[] = [
  {
    acao: conferencia('previewBalanceAction'),
    formulario: () => formularioCom({ date: '2026-10-20' }),
    argumentos: (fd) => [fd.get('date')],
    semId: CONTA_UNICA,
    muda: [],
  },
  {
    acao: conferencia('checkpointAction'),
    formulario: () =>
      formularioCom({ date: '2026-10-20', statementBalance: '900,00', applyAdjustment: 'on' }),
    semId: CONTA_UNICA,
    semIdNoEsquema: 'data, saldo e ajuste',
    muda: ['audit_log', 'balance_checkpoints', 'transactions'],
  },
  {
    acao: 'src/app/(app)/ajustes/actions.ts#updateOpeningBalanceAction',
    formulario: () => formularioCom({ amount: '950,00', date: '2026-10-01' }),
    semId: CONTA_UNICA,
    semIdNoEsquema: 'valor e data',
    muda: ['audit_log', 'bank_accounts'],
  },
];

// ─────────── primeiros passos (EDU-106) ───────────

const inicio = (funcao: string) => `src/app/(app)/(inicio)/actions.ts#${funcao}`;

const PRIMEIROS_PASSOS: CasoAcao[] = [
  {
    acao: inicio('saveFirstBalanceAction'),
    formulario: () => formularioCom({ amount: '950,00', date: '2026-10-01' }),
    semId: CONTA_UNICA,
    semIdNoEsquema: 'valor, sinal e data',
    sucessoSemValor:
      'o formulário do primeiro saldo devolve null quando grava, e o erro de cada campo quando não',
    muda: ['audit_log', 'bank_accounts'],
  },
  {
    acao: inicio('chooseFirstStepAction'),
    formulario: () => formularioCom({}),
    argumentos: () => ['later'],
    semId: 'a escolha vai num cookie deste aparelho; a pessoa é a da sessão',
    sucessoSemValor: 'a ação só grava o cookie e não devolve nada',
    muda: [],
  },
];

// ─────────── tour guiado (EDU-162) ───────────

/** O seed nasce com o tour visto (EDU-162): sem zerar, a ação não teria o que gravar. Só a pessoa da sessão em A. */
async function tourPendenteEmA({ A, comoSuper }: Mundo): Promise<void> {
  const n = await comoSuper('A', async (sql) => {
    const r = await sql`UPDATE users SET tour_visto_em = NULL WHERE id = ${A.ids.pessoa}`;
    return r.count;
  });
  if (n !== 1) throw new Error('preparo do tour não achou a pessoa da sessão em A');
}

const TOUR: CasoAcao[] = [
  {
    acao: inicio('markTourSeenAction'),
    formulario: () => formularioCom({}),
    argumentos: () => [],
    semId: 'marca só a linha da pessoa da sessão (ctx.userId), sem nada do navegador',
    preparo: tourPendenteEmA,
    muda: ['users'],
  },
];

export const ACOES_DE_CONTAS: CasoAcao[] = [
  ...CATEGORIAS,
  ...ORCAMENTOS,
  ...LANCAMENTOS,
  ...FIXOS,
  ...EMPRESTIMOS,
  ...BENEFICIOS,
  ...SALDO,
  ...PRIMEIROS_PASSOS,
  ...TOUR,
];
