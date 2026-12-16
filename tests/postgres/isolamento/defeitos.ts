/**
 * Defeitos ligados de propósito, sem alterar `src/` (EDU-90). Servem para cobrar a falha da própria prova.
 */
import { createDb } from '@/db/client';
import { createHouseholdResolver, getHouseholdDb, type HouseholdResolver } from '@/db/household-db';
import { users } from '@/db/schema';
import type { ServiceCtx } from '@/server/context';
import { arquivoDoPedido, ruidoDoPedido } from './arnes';
import type { Mundo } from './familias';

const globais = globalThis as unknown as { __finahHouseholdResolver?: HouseholdResolver };

/**
 * O resolvedor devolve o banco de B: sempre (M1) ou só nos pedidos de um arquivo (M3). Trocar o resolvedor, e não a
 * sessão, alcança também a tela que chama `getHouseholdDb` direto.
 */
export async function ligarBancoDeB({ B }: Mundo, soEm?: string): Promise<void> {
  await globais.__finahHouseholdResolver?.closeAll();
  const real = createHouseholdResolver({ baseUrl: process.env.DATABASE_URL! });
  globais.__finahHouseholdResolver = {
    ...real,
    getHouseholdDb: (sessao) =>
      real.getHouseholdDb(
        soEm === undefined || soEm === arquivoDoPedido()
          ? { ...sessao, householdId: B.ids.familia, dbName: B.dbName }
          : sessao,
      ),
  };
}

export async function desligarBancoDeB(): Promise<void> {
  await globais.__finahHouseholdResolver?.closeAll();
  delete globais.__finahHouseholdResolver;
}

/** Com a pessoa de A também no banco de B, a chave estrangeira do autor não segura a gravação. */
export async function porPessoaDeAEmB({ A, B }: Mundo): Promise<void> {
  const { db, client } = createDb(new URL(`/${B.dbName}`, process.env.DATABASE_URL).toString(), { max: 1 });
  await db.insert(users).values({ id: A.ids.pessoa, name: 'A em B', email: A.email, passwordHash: '-' });
  await client.end({ timeout: 5 });
}

/** M4: guarda o resumo do cartão pelo id dele, sem a Família na chave. Desligado, não guarda nada. */
export const memoriaSemFamilia = { ligada: false, guardados: new Map<string, unknown>() };

/** Fábrica do `vi.mock('@/db/queries/cards')`. */
export async function simularCartoesComMemoria(original: () => Promise<object>) {
  const real = (await original()) as typeof import('@/db/queries/cards');
  const listCardSummaries: typeof real.listCardSummaries = async (db, hoje, opcoes = {}) => {
    const { ligada, guardados } = memoriaSemFamilia;
    if (!ligada || !opcoes.cardId) return real.listCardSummaries(db, hoje, opcoes);
    if (!guardados.has(opcoes.cardId)) {
      guardados.set(opcoes.cardId, await real.listCardSummaries(db, hoje, opcoes));
    }
    return guardados.get(opcoes.cardId) as Awaited<ReturnType<typeof real.listCardSummaries>>;
  };
  return { ...real, listCardSummaries };
}

/** M7: guarda o saldo, ou os totais do mês, no processo: quem abre depois vê os de quem abriu antes. */
export const totaisSemFamilia = {
  ligado: null as 'saldo' | 'totais' | null,
  guardado: null as Promise<unknown> | null,
};

/** Um número só, sem texto nem id da outra Família: é o valor exato que tem que acusar. */
function guardarTotal<F extends (...args: never[]) => Promise<unknown>>(
  qual: 'saldo' | 'totais',
  real: F,
): F {
  return ((...args) => {
    if (totaisSemFamilia.ligado !== qual) return real(...args);
    return (totaisSemFamilia.guardado ??= real(...args));
  }) as F;
}

/** Fábrica do `vi.mock('@/db/queries/balance')`. */
export async function simularSaldoComMemoria(original: () => Promise<object>) {
  const real = (await original()) as typeof import('@/db/queries/balance');
  return { ...real, getAccountBalance: guardarTotal('saldo', real.getAccountBalance) };
}

/** Fábrica do `vi.mock('@/db/queries/reports')`. */
export async function simularTotaisComMemoria(original: () => Promise<object>) {
  const real = (await original()) as typeof import('@/db/queries/reports');
  return { ...real, cashSummary: guardarTotal('totais', real.cashSummary) };
}

/** M2: o contexto aceita a Família e o banco que vieram no pedido. */
export const familiaDoPedido = { ligada: false };

/**
 * M6: o pedido que chega enquanto outro busca o contexto aproveita a busca dele, de qualquer Família. Com um pedido de
 * cada vez, nunca aparece.
 */
export const contextoEmCurso = { ligado: false, busca: null as Promise<ServiceCtx> | null };

/** Fábrica do `vi.mock('@/server/session')`. */
export async function simularSessaoQueConfiaNoPedido(original: () => Promise<object>) {
  const real = (await original()) as typeof import('@/server/session');
  const getServiceCtx: typeof real.getServiceCtx = async () => {
    if (contextoEmCurso.ligado) {
      contextoEmCurso.busca ??= real.getServiceCtx().finally(() => (contextoEmCurso.busca = null));
      return contextoEmCurso.busca;
    }
    if (!familiaDoPedido.ligada) return real.getServiceCtx();
    const user = await real.requireCurrentUser();
    const { householdId, dbName } = ruidoDoPedido() as { householdId: string; dbName: string };
    const db = await getHouseholdDb({ ...user, householdId, dbName });
    return { ...(await real.getServiceCtx()), db, householdId };
  };
  return { ...real, getServiceCtx };
}
