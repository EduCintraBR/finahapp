/**
 * Duas Famílias fictícias em Postgres real, para a prova de isolamento (EDU-90).
 *
 * A mesma função cria A e B, com as mesmas chaves e conteúdo diferente. O conteúdo entra pela camada de serviço, como
 * `finah_app`; SQL direto só fixa ids (e cria a segunda conta bancária, que não tem serviço).
 * `DATABASE_URL` (superusuário) serve para criar, conferir e apagar os bancos temporários.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { vi } from 'vitest';
import { createRestrictedDatabase, SYSTEM_DATABASES } from '@/db/central';
import type { CentralDB } from '@/db/central-client';
import { runCentralStep } from '@/db/central-setup';
import type { HouseholdResolver } from '@/db/household-db';
import { applyRoles, ROLES } from '@/db/roles';
import { LETRAS, preencher, registrarNoCentral, type Fixtura, type Letra } from './semente';

export { CHAVES_REPETIDAS, ID_INEXISTENTE } from './semente';
export type { Chave, ChaveDeValor, Fixtura, Letra } from './semente';

const BANCO: Record<Letra, string> = { A: 'hh_iso_a', B: 'hh_iso_b' };
const MOLDE: Record<Letra, string> = { A: 'hh_iso_a_molde', B: 'hh_iso_b_molde' };
const CENTRAL = 'finah_central_iso_test';
const MOLDE_DO_CENTRAL = `${CENTRAL}_molde`;
const BANCOS = [...Object.values(BANCO), ...Object.values(MOLDE), CENTRAL, MOLDE_DO_CENTRAL];

/** "Agora" do app e do fixture. Cai dentro do período de `tests/fixtures/nubank-card.ofx`. O Postgres segue no dele. */
const AGORA = new Date('2026-10-20T15:00:00Z');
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
      familias[letra] = await comoSuper(BANCO[letra], (sql) =>
        preencher(letra, BANCO[letra], sql, urlApp(BANCO[letra])),
      );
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
