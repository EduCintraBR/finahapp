/**
 * Duas Famílias fictícias em Postgres real, para a prova de isolamento (EDU-90).
 *
 * A mesma função cria A e B, com as mesmas chaves e conteúdo diferente. O conteúdo entra pela camada de serviço, como
 * `finah_app`; SQL direto só fixa ids (e cria a segunda conta bancária, que não tem serviço).
 * `DATABASE_URL` (superusuário) serve para criar, conferir e apagar os bancos temporários.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { vi } from 'vitest';
import { createRestrictedDatabase, SYSTEM_DATABASES } from '@/db/central';
import type { CentralDB } from '@/db/central-client';
import { runCentralStep } from '@/db/central-setup';
import { createDb } from '@/db/client';
import type { HouseholdResolver } from '@/db/household-db';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { today } from '@/domain/dates';
import { MEDICINE_FORMS } from '@/domain/stock/medicine';
import { importAccountStatement } from '@/server/account-imports';
import { hashPassword } from '@/server/auth/password';
import { generateRecoveryCodes, hashRecoveryCode } from '@/server/auth/recovery-codes';
import { appKeys, seal } from '@/server/auth/secret-box';
import { generateTotpSecret } from '@/server/auth/totp';
import { createBenefitCard, createBenefitSpend } from '@/server/benefits';
import { setBudget } from '@/server/budgets';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard } from '@/server/cards';
import { createCategory, createSubcategory, setCategoryArchived } from '@/server/categories';
import { createCheckpoint } from '@/server/checkpoints';
import type { ServiceCtx } from '@/server/context';
import { createEntry } from '@/server/entries';
import { importCardStatement } from '@/server/imports';
import { anticipate, payInvoice } from '@/server/invoice-ops';
import { createLoan } from '@/server/loans';
import { createTemplate } from '@/server/recurring';
import {
  anticipationInput,
  benefitCardInput,
  benefitSpendInput,
  budgetInput,
  cardInput,
  cardPurchaseInput,
  checkpointInput,
  entryInput,
  invoicePaymentInput,
  loanInput,
  templateInput,
} from '@/server/schemas';
import {
  addStockLot,
  createStockCategory,
  createStockLocation,
  createStockPerson,
  createStockProduct,
  updateStockProduct,
} from '@/server/stock';
import { stockLotInput, stockProductInput } from '@/server/stock-schemas';

export type Letra = 'A' | 'B';
const LETRAS = ['A', 'B'] as const;

/** Ids fixos. A posição na lista é o número do id, igual nas duas Famílias. */
const CHAVES_PROPRIAS = [
  'familia',
  'pessoa',
  'conjuge',
  'conta',
  'categoria',
  /** com compra parcelada em aberto */
  'cartao',
  /** sem compra nenhuma: pode ser arquivado */
  'cartaoLivre',
  'categoriaCasa',
  'produto',
] as const;
/** Linhas com o MESMO UUID em A e B e conteúdo diferente. Id de login nunca repete (é chave no central). */
export const CHAVES_REPETIDAS = [
  'contaRepetida',
  'categoriaRepetida',
  'cartaoRepetido',
  'produtoRepetido',
] as const;
/** Ids que o serviço gera: diferentes em A e B, e ninguém precisa deles fixos. */
type ChaveGerada =
  | 'compra'
  | 'plano'
  | 'fatura'
  | 'subcategoria'
  | 'categoriaReceita'
  | 'gasto'
  | 'salario'
  | 'boleto'
  | 'luz'
  | 'renda'
  | 'assinatura'
  | 'vale'
  | 'carteira'
  | 'mercado'
  | 'emprestimo'
  | 'orcamento'
  | 'extrato'
  | 'faturaImportada'
  | 'local'
  | 'morador'
  | 'lote'
  | 'loja'
  | 'compraNaLoja'
  | 'faturaDaLoja'
  | 'cartaoDoMes'
  | 'sofa'
  | 'faturaDoMes'
  // Partidas das ações: cada uma precisa de uma linha no estado certo.
  | 'categoriaLivre'
  | 'categoriaArquivada'
  | 'parcela2'
  | 'parcela3'
  | 'pagamento'
  | 'prestacao'
  | 'itemNaFatura'
  | 'linhaDaFatura'
  | 'linhaDaFaturaNova'
  | 'linhaDoPagamento'
  | 'debito'
  | 'linhaDoExtrato'
  | 'linhaDoExtratoNova'
  | 'categoriaCasaVazia'
  | 'produtoVazio'
  | 'remedio'
  | 'caixa'
  | 'movimento';
type ChaveFixa = (typeof CHAVES_PROPRIAS)[number] | (typeof CHAVES_REPETIDAS)[number];
export type Chave = ChaveFixa | ChaveGerada;

const uuid = (dono: 'a' | 'b' | 'c' | 'd', n: number) =>
  `${dono}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** UUID v4 válido que não existe em nenhum banco. */
export const ID_INEXISTENTE = uuid('d', 1);

function idFixo(letra: Letra, chave: ChaveFixa): string {
  const repetida = (CHAVES_REPETIDAS as readonly string[]).indexOf(chave);
  if (repetida >= 0) return uuid('c', repetida + 1);
  return uuid(letra === 'A' ? 'a' : 'b', (CHAVES_PROPRIAS as readonly string[]).indexOf(chave) + 1);
}

/** Centavos por área: primos entre si (conferido em `preencher`), e os de B maiores que qualquer soma dos de A. */
const VALORES = {
  A: {
    saldo: 104_003,
    limite: 121_001,
    limiteLivre: 133_013,
    limiteRepetido: 147_011,
    limiteLoja: 151_007,
    limiteDoMes: 167_009,
    compra: 1_999,
    compraNaLoja: 2_111,
    lojaSemJuros: 1_907,
    sofa: 4_007,
    economia: 709,
    gasto: 2_003,
    salario: 3_011,
    boleto: 1_009,
    luz: 1_103,
    renda: 1_201,
    assinatura: 1_301,
    credito: 1_409,
    carteira: 1_511,
    mercado: 607,
    emprestimo: 1_601,
    divida: 1_709,
    orcamento: 1_801,
    conferencia: 1_901,
  },
  B: {
    saldo: 98_101_103,
    limite: 2_924_021,
    limiteLivre: 812_011,
    limiteRepetido: 873_017,
    limiteLoja: 883_013,
    limiteDoMes: 3_011_011,
    compra: 765_431,
    compraNaLoja: 757_019,
    lojaSemJuros: 747_011,
    sofa: 1_912_003,
    economia: 307_019,
    gasto: 701_009,
    salario: 711_001,
    boleto: 721_003,
    luz: 731_033,
    renda: 741_001,
    assinatura: 751_001,
    credito: 771_011,
    carteira: 781_003,
    mercado: 601_021,
    emprestimo: 791_003,
    divida: 801_001,
    orcamento: 821_003,
    conferencia: 831_023,
  },
} as const;
type Valores = Record<keyof (typeof VALORES)['A'], number>;

/** Compras iguais nas duas Famílias: têm o valor de uma linha dos arquivos importados. */
const DEBITO = 1_700;
const MERCEARIA = 3_022;
/** Pago da fatura do cartão. */
const PAGO: Record<Letra, number> = { A: 107, B: 10_711 };

/**
 * O que cada Família tem que ver de saldo e de total em `AGORA`, depois da geração do dia (EDU-90). A conta é feita aqui,
 * pelas fórmulas canônicas do CLAUDE.md, e nunca com funções do app: um total guardado sem a Família não é nenhum dos
 * valores gravados, e só o número exato o denuncia.
 */
function calcular(v: Valores, pago: number) {
  // O sofá em 3x: a 1ª parcela (com o resto da divisão) vence em outubro, a 2ª em novembro e a 3ª foi antecipada.
  const parcelaDoSofa = Math.floor(v.sofa / 3);
  const faturaDoMes = v.sofa - 2 * parcelaDoSofa;
  const antecipado = parcelaDoSofa - v.economia;

  const saiu = v.gasto + DEBITO + pago + antecipado;
  const saldoAtual = v.saldo + v.salario + v.emprestimo - saiu;
  // A fatura do cartão e a do crediário vencem em novembro.
  const aPagar = v.boleto + v.luz + faturaDoMes;
  const previsto = saldoAtual + v.renda - aPagar;
  const naConta = v.gasto + DEBITO + v.boleto + v.luz + v.mercado;
  // De novembro a abril: 6 meses de fixos, e tudo que foi parcelado já acabou. A 1ª assinatura está na fatura de novembro.
  const faltaPagar =
    v.compra + MERCEARIA - pago + v.compraNaLoja + parcelaDoSofa + v.divida + 6 * (v.luz + v.assinatura);
  return {
    saldoAtual,
    saiu,
    aPagar,
    saidasDoMes: saiu + aPagar,
    previsto,
    saldoEmAbril: previsto + 6 * v.renda - faltaPagar,
    faturaDoMes,
    antecipado,
    gastoMensal: naConta + faturaDoMes + antecipado,
    gastoBruto: naConta + v.compra + MERCEARIA + v.assinatura + v.compraNaLoja + v.sofa,
    limiteDisponivel: v.limite - v.compra - MERCEARIA - v.assinatura + pago,
    disponivelDoMes: v.limiteDoMes - faturaDoMes - parcelaDoSofa,
    saldoDaCarteira: v.carteira + v.credito - v.mercado,
  };
}
export type ChaveDeValor = keyof Valores | keyof ReturnType<typeof calcular>;
const ESPERADOS: Record<Letra, Record<ChaveDeValor, number>> = {
  A: { ...VALORES.A, ...calcular(VALORES.A, PAGO.A) },
  B: { ...VALORES.B, ...calcular(VALORES.B, PAGO.B) },
};

const maiorDivisorComum = (a: number, b: number): number => (b === 0 ? a : maiorDivisorComum(b, a % b));

export type Fixtura = {
  letra: Letra;
  dbName: string;
  email: string;
  ids: Record<Chave, string>;
  /** Tudo que só existe nesta Família: textos (`ZZA…` ou `ZZB…`), e-mails, banco e ids próprios. */
  marcadores: string[];
  /** gravados e calculados: cada um só vale para esta Família */
  valores: Record<ChaveDeValor, number>;
  /** O que só a pessoa desta Família sabe, com o hash ou o segredo cifrado no central. */
  acesso: Acesso;
};
type Acesso = {
  senha: string;
  /** autenticador ativo e o que está no meio da troca */
  segredo: string;
  segredoNovo: string;
  codigoDeRecuperacao: string;
};

const BANCO: Record<Letra, string> = { A: 'hh_iso_a', B: 'hh_iso_b' };
const MOLDE: Record<Letra, string> = { A: 'hh_iso_a_molde', B: 'hh_iso_b_molde' };
const CENTRAL = 'finah_central_iso_test';
const MOLDE_DO_CENTRAL = `${CENTRAL}_molde`;
const BANCOS = [...Object.values(BANCO), ...Object.values(MOLDE), CENTRAL, MOLDE_DO_CENTRAL];

/** "Agora" do app e do fixture. Cai dentro do período de `tests/fixtures/nubank-card.ofx`. O Postgres segue no dele. */
const AGORA = new Date('2026-10-20T15:00:00Z');
/** Dia em que o fixture cadastra fixos e benefícios: os itens de outubro ficam para a primeira tela que abrir. */
const ANTES_DA_GERACAO = '2026-09-30';

/** Um texto por tabela: `linhas:md5`. */
type ResumoDoBanco = Record<string, string>;
/** Banco de A, banco de B e o central em duas partes: as linhas que citam B e todas as outras. */
export type Resumo = {
  A: ResumoDoBanco;
  B: ResumoDoBanco;
  centralDeB: ResumoDoBanco;
  centralSemB: ResumoDoBanco;
};

export type Mundo = {
  A: Fixtura;
  B: Fixtura;
  /** SQL direto, para o caso que precisa de outro ponto de partida. `recriar` desfaz. */
  comoSuper<T>(banco: Letra | 'central', fn: (sql: postgres.Sql) => Promise<T>): Promise<T>;
  resumo(): Promise<Resumo>;
  /** Volta a Família e o central ao estado do fixture, a partir do molde. */
  recriar(letra: Letra): Promise<void>;
  encerrar(): Promise<void>;
};

const globais = globalThis as unknown as {
  __finahHouseholdResolver?: HouseholdResolver;
  __finahCentralDb?: CentralDB & { $client: postgres.Sql };
  __finahLoginLimiter?: unknown;
};

/** Tabelas com resumo diferente, inclusive a que apareceu ou sumiu. */
export function tabelasAlteradas(antes: ResumoDoBanco, depois: ResumoDoBanco): string[] {
  return [...new Set([...Object.keys(antes), ...Object.keys(depois)])]
    .filter((t) => antes[t] !== depois[t])
    .sort();
}

/** Resumo de todas as tabelas de `public`, lidas do catálogo. Com `donos`, só as linhas que citam (ou não) um deles. */
export async function resumirBanco(
  sql: postgres.Sql | postgres.TransactionSql,
  donos: string[] | null = null,
  citam = true,
): Promise<ResumoDoBanco> {
  const tabelas = await sql<{ nome: string }[]>`
    SELECT tablename AS nome FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
  `;
  const filtro = donos
    ? `WHERE ${citam ? '' : 'NOT '}EXISTS (SELECT 1 FROM unnest($1::text[]) d WHERE strpos(t::text, d) > 0)`
    : '';
  // Uma consulta só: todas as tabelas no mesmo instante.
  const consulta = tabelas
    .map(
      ({ nome }) =>
        `SELECT '${nome}' AS nome, count(*) || ':' || md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS valor
           FROM public."${nome}" t ${filtro}`,
    )
    .join(' UNION ALL ');
  const linhas = await sql.unsafe<{ nome: string; valor: string }[]>(consulta, donos ? [donos] : []);
  return Object.fromEntries(linhas.map((l) => [l.nome, l.valor]));
}

export async function criarMundo(): Promise<Mundo> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const base = process.env.DATABASE_URL;
  if (!base)
    throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
  const centralAnterior = process.env.CENTRAL_DATABASE_URL;
  const segredoAnterior = process.env.AUTH_SECRET;
  const senhaApp = randomBytes(16).toString('hex');
  const senhaProvisionador = randomBytes(16).toString('hex');

  const url = (banco: string, usuario?: string, senha?: string) => {
    const u = new URL(base);
    u.pathname = `/${banco}`;
    if (usuario !== undefined) u.username = usuario;
    if (senha !== undefined) u.password = senha;
    return u.toString();
  };
  const urlApp = (banco: string) => url(banco, ROLES.app, senhaApp);
  /** Conexão curta de superusuário: não fica nenhuma aberta, para o Postgres aceitar copiar e apagar o banco. */
  const comoSuper = async <T>(banco: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> => {
    const sql = postgres(url(banco), { max: 1, onnotice: () => {} });
    try {
      return await fn(sql);
    } finally {
      await sql.end({ timeout: 5 });
    }
  };

  const admin = postgres(url('postgres'), { max: 1, onnotice: () => {} });
  let bancosDoSistema: string[] = [];

  /** O Postgres só copia um banco sem conexão aberta. */
  async function fecharConexoesDoApp() {
    await globais.__finahHouseholdResolver?.closeAll().catch(() => {});
    await globais.__finahCentralDb?.$client.end({ timeout: 5 }).catch(() => {});
    delete globais.__finahCentralDb;
  }

  async function encerrar() {
    process.env.DATABASE_URL = base;
    if (centralAnterior === undefined) delete process.env.CENTRAL_DATABASE_URL;
    else process.env.CENTRAL_DATABASE_URL = centralAnterior;
    if (segredoAnterior === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = segredoAnterior;
    delete globais.__finahLoginLimiter;
    await fecharConexoesDoApp();
    delete globais.__finahHouseholdResolver;
    for (const banco of BANCOS) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`).catch(() => {});
    }
    // O passo `prepare` do central tira o acesso de PUBLIC nos bancos do sistema: devolve o que havia.
    for (const banco of bancosDoSistema) {
      await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${banco}" TO PUBLIC`).catch(() => {});
    }
    await admin.end({ timeout: 5 }).catch(() => {});
    vi.useRealTimers();
  }

  /** Banco novo a partir de outro. O `CREATE DATABASE … TEMPLATE` não copia as permissões do banco: aplica de novo. */
  async function copiar(origem: string, destino: string) {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${destino} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${destino} TEMPLATE ${origem}`);
    await admin.unsafe(`REVOKE ALL ON DATABASE ${destino} FROM PUBLIC`);
    await admin.unsafe(`GRANT CONNECT ON DATABASE ${destino} TO ${ROLES.app}`);
  }

  try {
    vi.useFakeTimers({ toFake: ['Date'], now: AGORA });
    // Cifra os segredos do autenticador e os hashes dos códigos de recuperação.
    process.env.AUTH_SECRET = randomBytes(32).toString('hex');
    for (const banco of BANCOS) await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
    const abertos = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    bancosDoSistema = abertos.map((r) => r.datname);

    for (const letra of LETRAS) {
      await createRestrictedDatabase(admin, BANCO[letra]);
      await comoSuper(BANCO[letra], async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: 'drizzle' });
        await applyRoles(sql, { appPassword: senhaApp, provisionerPassword: senhaProvisionador });
      });
    }
    // Mesmos passos da publicação. Antes do conteúdo: o central recusa migrar com usuário na Família e sem contas.
    await runCentralStep('prepare', url(BANCO.A), { dbName: CENTRAL });
    await runCentralStep('migrate', url(BANCO.A, ROLES.provisioner, senhaProvisionador), { dbName: CENTRAL });
    await runCentralStep('grants', url(BANCO.A), { dbName: CENTRAL });

    const familias = {} as Record<Letra, Fixtura>;
    for (const letra of LETRAS) {
      familias[letra] = await comoSuper(BANCO[letra], (sql) => preencher(letra, sql, urlApp(BANCO[letra])));
      await comoSuper(CENTRAL, (sql) => registrarNoCentral(familias[letra], sql));
      await copiar(BANCO[letra], MOLDE[letra]);
    }
    await copiar(CENTRAL, MOLDE_DO_CENTRAL);

    process.env.DATABASE_URL = urlApp(BANCO.A);
    process.env.CENTRAL_DATABASE_URL = urlApp(CENTRAL);

    const { ids, email } = familias.B;
    const donosNoCentral = [ids.familia, ids.pessoa, ids.conjuge, email];
    return {
      ...familias,
      comoSuper: (banco, fn) => comoSuper(banco === 'central' ? CENTRAL : BANCO[banco], fn),
      async resumo() {
        const [A, B, centralDeB, centralSemB] = await Promise.all([
          comoSuper(BANCO.A, (sql) => resumirBanco(sql)),
          comoSuper(BANCO.B, (sql) => resumirBanco(sql)),
          comoSuper(CENTRAL, (sql) => resumirBanco(sql, donosNoCentral)),
          comoSuper(CENTRAL, (sql) => resumirBanco(sql, donosNoCentral, false)),
        ]);
        return { A, B, centralDeB, centralSemB };
      },
      async recriar(letra) {
        await fecharConexoesDoApp();
        await copiar(MOLDE[letra], BANCO[letra]);
        await copiar(MOLDE_DO_CENTRAL, CENTRAL);
        // As tentativas de entrar ficam na memória do processo.
        delete globais.__finahLoginLimiter;
      },
      encerrar,
    };
  } catch (err) {
    await encerrar();
    throw err;
  }
}

/** Conteúdo da Família. Novas áreas entram aqui, com chave, texto `ZZ<letra>-<área>` e valor próprios. */
async function preencher(letra: Letra, superSql: postgres.Sql, urlDoApp: string): Promise<Fixtura> {
  const valores = VALORES[letra];
  const textos: string[] = [];
  const texto = (area: string) => {
    const t = `ZZ${letra}-${area}`;
    const ambiguo = textos.find((outro) => outro.startsWith(t) || t.startsWith(outro));
    if (ambiguo) throw new Error(`Fixture: "${t}" e "${ambiguo}" se confundem na busca.`);
    textos.push(t);
    return t;
  };
  const reais = (centavos: number) =>
    `${Math.floor(centavos / 100)},${String(centavos % 100).padStart(2, '0')}`;
  const ids = {} as Record<Chave, string>;
  const etiquetas: string[] = [];
  const numeros = Object.values(valores);
  numeros.forEach((um, i) => {
    const outro = numeros.slice(i + 1).find((n) => maiorDivisorComum(um, n) !== 1);
    if (outro) throw new Error(`Fixture: os valores ${um} e ${outro} têm divisor comum.`);
  });
  const esperados = LETRAS.flatMap((l) => Object.values(ESPERADOS[l]));
  const repetido = esperados.find((n, i) => esperados.indexOf(n) !== i);
  if (repetido) throw new Error(`Fixture: o valor ${repetido} não diz de quem é.`);

  /** Troca o id gerado pelo fixo, na linha e na auditoria dela. Só serve antes de outra linha apontar para ela. */
  async function fixar(tabela: string, chave: ChaveFixa, gerado: string): Promise<string> {
    const fixo = idFixo(letra, chave);
    const linhas =
      await superSql`UPDATE ${superSql(tabela)} SET id = ${fixo} WHERE id = ${gerado} RETURNING id`;
    if (linhas.length !== 1) throw new Error(`Fixture: ${chave} não encontrada em ${tabela}.`);
    await superSql`
      UPDATE audit_log SET entity_id = ${fixo}, after = replace(after::text, ${gerado}, ${fixo})::jsonb
       WHERE entity_id = ${gerado}
    `;
    ids[chave] = fixo;
    return fixo;
  }

  const email = `zz${letra.toLowerCase()}-pessoa@familia.test`;
  const emailConjuge = `zz${letra.toLowerCase()}-conjuge@familia.test`;
  const { db, client } = createDb(urlDoApp, { max: 1 });
  try {
    await seed(
      db,
      seedConfigFromEnv({
        SEED_USER1_NAME: texto('pessoa'),
        SEED_USER1_EMAIL: email,
        SEED_USER1_PASSWORD: randomBytes(16).toString('hex'),
        SEED_USER2_NAME: texto('conjuge'),
        SEED_USER2_EMAIL: emailConjuge,
        SEED_USER2_PASSWORD: randomBytes(16).toString('hex'),
        SEED_ACCOUNT_NAME: texto('conta'),
        SEED_OPENING_BALANCE: reais(valores.saldo),
        SEED_OPENING_BALANCE_DATE: '2026-10-01',
      }),
    );
    const usuarios = await superSql<{ id: string; email: string }[]>`SELECT id, email FROM users`;
    await fixar('users', 'pessoa', usuarios.find((u) => u.email === email)!.id);
    await fixar('users', 'conjuge', usuarios.find((u) => u.email === emailConjuge)!.id);
    const [conta] = await superSql<{ id: string }[]>`SELECT id FROM bank_accounts`;
    await fixar('bank_accounts', 'conta', conta!.id);

    ids.familia = idFixo(letra, 'familia');
    ids.contaRepetida = idFixo(letra, 'contaRepetida');
    await superSql`
      INSERT INTO bank_accounts (id, name, opening_balance_date)
      VALUES (${ids.contaRepetida}, ${texto('repetida-conta')}, '2026-10-01')
    `;

    const ctx: ServiceCtx = { db, userId: ids.pessoa, householdId: ids.familia, today: today() };
    const categoria = async (chave: 'categoria' | 'categoriaRepetida', area: string) => {
      const aliases = [texto(`apelido-${area}`)];
      const { id } = await createCategory(ctx, { kind: 'EXPENSE', name: texto(area), aliases });
      return fixar('categories', chave, id);
    };
    await categoria('categoria', 'categoria');
    await categoria('categoriaRepetida', 'repetida-categoria');
    const subcategoria = { parentId: ids.categoria, name: texto('sub'), aliases: [] };
    ids.subcategoria = (await createSubcategory(ctx, subcategoria)).id;
    const simples = async (area: string) =>
      (await createCategory(ctx, { kind: 'EXPENSE', name: texto(area), aliases: [] })).id;
    ids.categoriaLivre = await simples('sem-uso-categoria');
    ids.categoriaArquivada = await simples('arquivada-categoria');
    await setCategoryArchived(ctx, ids.categoriaArquivada, true);
    const receita = texto('receita-categoria');
    ids.categoriaReceita = (await createCategory(ctx, { kind: 'INCOME', name: receita, aliases: [] })).id;

    const cartao = async (
      chave: 'cartao' | 'cartaoLivre' | 'cartaoRepetido',
      area: string,
      limite: number,
    ) => {
      const { id } = await createCard(
        ctx,
        cardInput.parse({
          name: texto(area),
          issuer: texto(`emissor-${area}`),
          limitTotal: reais(limite),
          closingDay: 9,
          dueDay: 16,
        }),
      );
      return fixar('credit_cards', chave, id);
    };
    await cartao('cartao', 'cartao', valores.limite);
    await cartao('cartaoLivre', 'livre', valores.limiteLivre);
    await cartao('cartaoRepetido', 'repetido-cartao', valores.limiteRepetido);

    const compra = await createCardPurchase(
      ctx,
      cardPurchaseInput.parse({
        cardId: ids.cartao,
        amount: reais(valores.compra),
        installments: 3,
        description: texto('compra'),
        categoryId: ids.categoria,
        date: '2026-10-15',
        beneficiaryUserId: ids.pessoa,
        notes: texto('observacao'),
      }),
    );
    ids.compra = compra.transactionId;
    ids.plano = compra.planId;
    ids.fatura = compra.invoiceId;
    const parcelas = await superSql<{ id: string; numero: number }[]>`
      SELECT id, installment_number AS numero FROM invoice_items WHERE installment_plan_id = ${ids.plano}
    `;
    ids.parcela2 = parcelas.find((p) => p.numero === 2)!.id;
    ids.parcela3 = parcelas.find((p) => p.numero === 3)!.id;
    // Mesmo valor de uma linha da fatura importada: dá para conciliar as duas.
    const naFatura = await createCardPurchase(
      ctx,
      cardPurchaseInput.parse({
        cardId: ids.cartao,
        amount: reais(MERCEARIA),
        installments: 1,
        description: texto('mercearia'),
        categoryId: ids.categoria,
        date: '2026-10-16',
      }),
    );
    const [item] = await superSql<{ id: string }[]>`
      SELECT id FROM invoice_items WHERE installment_plan_id = ${naFatura.planId}
    `;
    ids.itemNaFatura = item!.id;

    const loja = {
      kind: 'STORE_CREDIT',
      name: texto('loja'),
      limitTotal: reais(valores.limiteLoja),
      firstDueDays: '40',
      closeBeforeDays: '7',
    };
    ids.loja = (await createCard(ctx, cardInput.parse(loja))).id;
    const naLoja = {
      cardId: ids.loja,
      amount: reais(valores.compraNaLoja),
      originalAmount: reais(valores.lojaSemJuros),
      installments: 3,
      description: texto('geladeira'),
      categoryId: ids.categoria,
      date: '2026-10-15',
      notes: texto('nota-da-loja'),
    };
    const compraNaLoja = await createCardPurchase(ctx, cardPurchaseInput.parse(naLoja));
    ids.compraNaLoja = compraNaLoja.planId;
    ids.faturaDaLoja = compraNaLoja.invoiceId;

    // Fechada e a vencer ainda em outubro, com a última parcela antecipada com desconto.
    const limitTotal = reais(valores.limiteDoMes);
    const doMes = { name: texto('do-mes'), limitTotal, closingDay: 16, dueDay: 23 };
    ids.cartaoDoMes = (await createCard(ctx, cardInput.parse(doMes))).id;
    const sofa = await createCardPurchase(
      ctx,
      cardPurchaseInput.parse({
        cardId: ids.cartaoDoMes,
        amount: reais(valores.sofa),
        installments: 3,
        description: texto('sofa'),
        categoryId: ids.categoria,
        date: '2026-10-12',
      }),
    );
    ids.sofa = sofa.planId;
    ids.faturaDoMes = sofa.invoiceId;
    const [ultima] = await superSql<{ id: string }[]>`
      SELECT id FROM invoice_items WHERE installment_plan_id = ${ids.sofa} AND installment_number = 3
    `;
    const antecipacao = {
      itemIds: [ultima!.id],
      paid: reais(ESPERADOS[letra].antecipado),
      date: '2026-10-20',
      settlement: 'DIRECT_PAYMENT',
    };
    await anticipate(ctx, ids.sofa, anticipationInput.parse(antecipacao));

    await preencherConta();
    await preencherMesSeguinte();
    await preencherImportacoes();

    const { id: categoriaCasa } = await createStockCategory(ctx, {
      name: texto('casa-categoria'),
      parentId: null,
    });
    await fixar('stock_categories', 'categoriaCasa', categoriaCasa);
    ids.local = (await createStockLocation(ctx, texto('local'))).id;
    ids.morador = (await createStockPerson(ctx, texto('morador'))).id;
    ids.categoriaCasaVazia = (
      await createStockCategory(ctx, { name: texto('sem-uso-casa'), parentId: null })
    ).id;
    const camposDoProduto = (area: string, mais: object = {}) =>
      stockProductInput.parse({
        name: texto(area),
        categoryId: ids.categoriaCasa,
        measure: 'UNIT',
        ...mais,
      });
    const produto = async (chave: 'produto' | 'produtoRepetido', area: string, mais: object = {}) => {
      const campos = camposDoProduto(area, mais);
      const { id } = await createStockProduct(ctx, { ...campos, personIds: [] });
      await fixar('stock_products', chave, id);
      // As pessoas apontam para o produto: entram depois do id fixo.
      if (campos.personIds.length > 0) await updateStockProduct(ctx, ids[chave], campos);
    };
    await produto('produto', 'produto', {
      defaultLocationId: ids.local,
      personIds: [ids.morador],
      // Abaixo do mínimo: aparece na lista de compras.
      minText: '5',
      targetText: '9',
      isMedicine: 'on',
      medicineForm: MEDICINE_FORMS[0]!.value,
      activeIngredient: texto('principio'),
      strength: texto('dosagem'),
      notes: texto('bula'),
    });
    await produto('produtoRepetido', 'repetido-produto');
    const lote = await addStockLot(
      ctx,
      stockLotInput.parse({
        productId: ids.produto,
        packages: '2',
        packageName: texto('embalagem'),
        locationId: ids.local,
        entryDate: '2026-10-12',
        // Vence em menos de 30 dias: aparece no rodízio e no início da Casa.
        expiryDate: '2026-11-05',
        notes: texto('nota-do-lote'),
      }),
    );
    ids.lote = lote.id;
    const [entrada] = await superSql<{ id: string }[]>`
      SELECT id FROM stock_movements WHERE lot_id = ${ids.lote}
    `;
    ids.movimento = entrada!.id;
    ids.produtoVazio = (await createStockProduct(ctx, camposDoProduto('sem-uso-produto'))).id;
    // Com prazo depois de aberto: é o que o "Abri" exige.
    const remedio = camposDoProduto('xarope', {
      isMedicine: 'on',
      medicineForm: MEDICINE_FORMS[0]!.value,
      openShelfLifeDays: '30',
    });
    ids.remedio = (await createStockProduct(ctx, remedio)).id;
    const caixa = { productId: ids.remedio, packages: '2', packageName: 'Caixa', entryDate: '2026-10-12' };
    const loteDaCaixa = await addStockLot(ctx, stockLotInput.parse(caixa));
    ids.caixa = loteDaCaixa.id;
    // O código da etiqueta vem do nome do produto: `ZZA-01`.
    etiquetas.push(lote.code, loteDaCaixa.code);

    /** Lançamentos da conta, empréstimo, orçamento e conferência de saldo. */
    async function preencherConta() {
      const lancar = async (chave: 'gasto' | 'salario' | 'boleto' | 'debito', mais: object) => {
        const { id } = await createEntry(
          ctx,
          entryInput.parse({
            kind: 'EXPENSE',
            amount: chave === 'debito' ? undefined : reais(valores[chave]),
            description: texto(chave),
            categoryId: ids.categoria,
            paymentMethod: 'PIX',
            date: '2026-10-12',
            beneficiaryUserId: ids.conjuge,
            notes: texto(`nota-${chave}`),
            ...mais,
          }),
        );
        ids[chave] = id;
      };
      await lancar('salario', { kind: 'INCOME', categoryId: ids.categoriaReceita });
      await lancar('gasto', {});
      await lancar('boleto', { paid: false, date: '2026-10-27', paymentMethod: 'BOLETO' });

      // Mesmo valor e dia de uma linha do extrato importado: dá para conciliar as duas.
      await lancar('debito', { amount: reais(DEBITO), date: '2026-10-02', paymentMethod: 'DEBIT' });

      const pagamento = {
        amount: reais(PAGO[letra]),
        date: '2026-10-20',
        paymentMethod: 'PIX',
      };
      ids.pagamento = (await payInvoice(ctx, ids.fatura, invoicePaymentInput.parse(pagamento))).transactionId;

      const emprestimo = {
        name: texto('emprestimo'),
        lender: texto('credor'),
        principal: reais(valores.emprestimo),
        total: reais(valores.divida),
        installments: 3,
        receivedDate: '2026-10-08',
        firstDueDate: '2026-11-10',
        notes: texto('nota-emprestimo'),
      };
      ids.emprestimo = (await createLoan(ctx, loanInput.parse(emprestimo))).id;
      const [prestacao] = await superSql<{ id: string }[]>`
        SELECT id FROM transactions WHERE loan_id = ${ids.emprestimo} AND loan_installment_number = 1
      `;
      ids.prestacao = prestacao!.id;
      const orcamento = { categoryId: ids.categoria, amount: reais(valores.orcamento), fromMonth: '2026-10' };
      ids.orcamento = (await setBudget(ctx, budgetInput.parse(orcamento))).id;
      const conferencia = { date: '2026-10-10', statementBalance: reais(valores.conferencia) };
      await createCheckpoint(ctx, checkpointInput.parse(conferencia));
    }

    /** Fixos, assinatura e cartão de benefícios: deixam a geração diária com o que fazer em outubro. */
    async function preencherMesSeguinte() {
      const antes: ServiceCtx = { ...ctx, today: ANTES_DA_GERACAO };
      const fixo = async (chave: 'luz' | 'renda' | 'assinatura', mais: object) => {
        const { id } = await createTemplate(
          antes,
          templateInput.parse({
            type: 'FIXED',
            direction: 'EXPENSE',
            description: texto(chave),
            categoryId: ids.categoria,
            amount: reais(valores[chave]),
            dayOfMonth: 25,
            paymentMethod: 'BOLETO',
            startMonth: '2026-10',
            ...mais,
          }),
        );
        ids[chave] = id;
      };
      await fixo('luz', {});
      await fixo('renda', { direction: 'INCOME', categoryId: ids.categoriaReceita, paymentMethod: 'PIX' });
      await fixo('assinatura', { paymentMethod: 'CREDIT_CARD', creditCardId: ids.cartao, dayOfMonth: 17 });

      const vale = {
        name: texto('vale'),
        issuer: texto('operadora'),
        creditRule: 'DAY_OF_MONTH',
        creditDay: 5,
        startMonth: '2026-10',
        wallets: [
          {
            name: texto('carteira'),
            monthlyCredit: reais(valores.credito),
            openingBalance: reais(valores.carteira),
          },
        ],
      };
      ids.vale = (await createBenefitCard(antes, benefitCardInput.parse(vale))).id;
      const [carteira] = await superSql<{ id: string }[]>`SELECT id FROM benefit_wallets`;
      ids.carteira = carteira!.id;
      const mercado = {
        walletId: ids.carteira,
        amount: reais(valores.mercado),
        description: texto('mercado'),
        categoryId: ids.categoria,
        date: '2026-10-14',
        notes: texto('nota-mercado'),
      };
      ids.mercado = (await createBenefitSpend(ctx, benefitSpendInput.parse(mercado))).transactionId;
    }

    /** Um extrato e uma fatura esperando revisão. Os arquivos são os dos testes de importação, com nomes e ids da Família. */
    async function preencherImportacoes() {
      const arquivo = (nome: string, trecho: string, area: string) => {
        const original = readFileSync(`tests/fixtures/${nome}`, 'utf8');
        if (!original.includes(trecho)) throw new Error(`Fixture: "${trecho}" não está em ${nome}.`);
        return Buffer.from(original.replace(trecho, texto(area)).replaceAll('<FITID>', `<FITID>${letra}`));
      };
      const extrato = await importAccountStatement(ctx, {
        fileName: texto('extrato.ofx'),
        bytes: arquivo('nubank-account.ofx', 'RECEITA FEDERAL', 'linha-do-extrato'),
      });
      ids.extrato = extrato.batchId;
      const fatura = await importCardStatement(ctx, {
        cardId: ids.cartao,
        fileName: texto('fatura.ofx'),
        bytes: arquivo('nubank-card.ofx', 'Clinica B', 'linha-da-fatura'),
      });
      ids.faturaImportada = fatura.batchId;
      const linha = async (lote: string, centavos: number) => {
        const linhas = await superSql<{ id: string }[]>`
          SELECT id FROM import_lines WHERE batch_id = ${lote} AND amount_cents = ${centavos}
        `;
        if (linhas.length !== 1) throw new Error(`Fixture: ${linhas.length} linhas de ${centavos}.`);
        return linhas[0]!.id;
      };
      ids.linhaDaFatura = await linha(ids.faturaImportada, -MERCEARIA);
      ids.linhaDaFaturaNova = await linha(ids.faturaImportada, -1200);
      ids.linhaDoPagamento = await linha(ids.faturaImportada, 5000);
      ids.linhaDoExtrato = await linha(ids.extrato, -DEBITO);
      ids.linhaDoExtratoNova = await linha(ids.extrato, -3613);
    }
  } finally {
    await client.end({ timeout: 5 });
  }

  const acesso: Acesso = {
    senha: texto('senha-de-entrar'),
    segredo: generateTotpSecret(),
    segredoNovo: generateTotpSecret(),
    codigoDeRecuperacao: generateRecoveryCodes(appKeys().recoveryKey, 1).codes[0]!,
  };
  const repetidos = new Set<string>(CHAVES_REPETIDAS.map((chave) => ids[chave]));
  return {
    letra,
    dbName: BANCO[letra],
    email,
    ids,
    marcadores: [
      ...textos,
      ...etiquetas,
      email,
      emailConjuge,
      BANCO[letra],
      acesso.segredo,
      acesso.segredoNovo,
      acesso.codigoDeRecuperacao,
      ...Object.values(ids).filter((id) => !repetidos.has(id)),
    ],
    valores: ESPERADOS[letra],
    acesso,
  };
}

async function registrarNoCentral(f: Fixtura, sql: postgres.Sql): Promise<void> {
  const { familia, pessoa, conjuge } = f.ids;
  await sql`
    INSERT INTO households (id, db_name, status, schema_version)
    VALUES (${familia}, ${f.dbName}, 'active', ${EXPECTED_SCHEMA_VERSION})
  `;
  for (const [id, email, papel] of [
    [pessoa, f.email, 'titular'],
    [conjuge, f.email.replace('pessoa', 'conjuge'), 'conjuge'],
  ] as const) {
    await sql`
      INSERT INTO accounts (id, email, name, password_hash, totp_enabled_at)
      VALUES (${id}, ${email}, ${`ZZ${f.letra}-${papel === 'titular' ? 'pessoa' : 'conjuge'}`}, 'sem-senha', now())
    `;
    if (id === pessoa) {
      const { key, recoveryKey } = appKeys();
      const { senha, segredo, segredoNovo, codigoDeRecuperacao } = f.acesso;
      await sql`
        UPDATE accounts
           SET password_hash = ${await hashPassword(senha)},
               totp_secret = ${seal(segredo, key)},
               totp_pending_secret = ${seal(segredoNovo, key)},
               recovery_code_hashes = ${[hashRecoveryCode(codigoDeRecuperacao, recoveryKey)]}
         WHERE id = ${id}
      `;
    }
    await sql`INSERT INTO memberships (account_id, household_id, role) VALUES (${id}, ${familia}, ${papel})`;
  }
}
