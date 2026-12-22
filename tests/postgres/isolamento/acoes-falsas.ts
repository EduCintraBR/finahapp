/**
 * Ações erradas de propósito, só para provar que o arnês acusa (EDU-90). Nenhuma é importada pelo app.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { getCentralDb } from '@/db/central-client';
import { accounts } from '@/db/central-schema';
import { creditCards } from '@/db/schema';
import { type ActionResult, fail, ok } from '@/lib/action-result';
import { getServiceCtx } from '@/server/session';

const RECUSA = fail('Cartão não encontrado.');

async function cartaoExiste(id: string): Promise<boolean> {
  const { db } = await getServiceCtx();
  return (await db.select().from(creditCards).where(eq(creditCards.id, id))).length > 0;
}

/** Lê `de` e `para`, e só confere `de`. */
export async function confereSoDe(_anterior: unknown, fd: FormData): Promise<ActionResult<null>> {
  fd.get('para');
  return (await cartaoExiste(String(fd.get('de')))) ? ok(null) : RECUSA;
}

/** O mesmo, e arquiva o cartão `de`. Arquivado não serve mais: a segunda chamada recusa por causa do `de`. */
export async function confereSoDeEArquiva(_anterior: unknown, fd: FormData): Promise<ActionResult<null>> {
  fd.get('para');
  const { db } = await getServiceCtx();
  const arquivados = await db
    .update(creditCards)
    .set({ archivedAt: new Date() })
    .where(and(eq(creditCards.id, String(fd.get('de'))), isNull(creditCards.archivedAt)))
    .returning();
  return arquivados.length > 0 ? ok(null) : RECUSA;
}

/** Lê o formulário inteiro de uma vez: não dá para saber que campo faltou. */
export async function leTudo(_anterior: unknown, fd: FormData): Promise<ActionResult<null>> {
  return (await cartaoExiste(String(Object.fromEntries(fd).de))) ? ok(null) : RECUSA;
}

/** O id só devia ir no destino, mas a resposta conta se a pessoa existe no central, seja de que Família for. */
export async function contaSeExiste(_anterior: unknown, fd: FormData): Promise<ActionResult<boolean>> {
  const pessoa = String(fd.get('voltarPara'));
  const achadas = await getCentralDb().select().from(accounts).where(eq(accounts.id, pessoa));
  return ok(achadas.length > 0);
}

/** Recusa certo, mas antes mexe na conta de quem chamou, no central. */
export async function recusaEMudaCentral(): Promise<ActionResult<null>> {
  const { userId } = await getServiceCtx();
  await getCentralDb().update(accounts).set({ name: 'ZZA-mudou' }).where(eq(accounts.id, userId));
  return RECUSA;
}

/** Erro como objeto, no formato dos formulários que dão certo com `null`: o controle com `sucessoSemValor` acusa. */
export async function erroComoObjeto(): Promise<{ form: string }> {
  return { form: 'x' };
}
