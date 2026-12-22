import { and, eq, isNull, sql } from 'drizzle-orm';
import { users } from '@/db/schema';
import type { ServiceCtx } from './context';

// EDU-162: "já viu o tour guiado" fica em users.tour_visto_em, no banco da Família. Nulo = ainda não viu.
// A pessoa é sempre a da sessão (ctx.userId): nada aqui recebe id do navegador.

/** A pessoa da sessão ainda não viu o tour? Lido no servidor, pela própria linha da pessoa. */
export async function tourPending(ctx: Pick<ServiceCtx, 'db' | 'userId'>): Promise<boolean> {
  const [row] = await ctx.db
    .select({ seenAt: users.tourVistoEm })
    .from(users)
    .where(eq(users.id, ctx.userId));
  return row !== undefined && row.seenAt === null;
}

/**
 * Marca o tour como visto para a pessoa da sessão. Repetir não muda nada: só grava se ainda estiver nulo.
 * Não passa pelo `.update()` do Drizzle, que também mexeria em updated_at: durante o tour a única mudança
 * no banco da Família é esta coluna (aceite da EDU-162). Sem audit_log pelo mesmo motivo.
 */
export async function markTourSeen(ctx: Pick<ServiceCtx, 'db' | 'userId'>): Promise<void> {
  await ctx.db.execute(
    sql`UPDATE ${users} SET ${sql.identifier(users.tourVistoEm.name)} = now()
        WHERE ${and(eq(users.id, ctx.userId), isNull(users.tourVistoEm))}`,
  );
}
