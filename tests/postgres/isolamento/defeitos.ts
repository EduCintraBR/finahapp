/**
 * Defeitos ligados de propósito, sem alterar `src/` (EDU-90). Servem para cobrar a falha da própria prova.
 */
import { createDb } from '@/db/client';
import { createHouseholdResolver, type HouseholdResolver } from '@/db/household-db';
import { users } from '@/db/schema';
import { arquivoDoPedido } from './arnes';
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
