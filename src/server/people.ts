import { asc, eq } from 'drizzle-orm';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, memberships } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import { users } from '@/db/schema';
import { acceptsPerson, type People } from '@/domain/people';
import { type ServiceCtx, type Tx, UserError } from './context';

/**
 * Pessoas da Família (EDU-107). O vínculo vem do central pela Família da sessão (`householdId` do vínculo ativo,
 * nunca de um id enviado pelo navegador); nome e cor vêm de `users` no banco da Família.
 * Ativo: vínculo sem `left_at` e 2FA ligado. Espera confirmação (sem 2FA): só nome. O resto de `users` saiu.
 */
export async function loadPeople(
  central: AnyCentralDB,
  db: AnyDB | Tx,
  householdId: string,
): Promise<People> {
  const [names, links] = await Promise.all([
    db.select({ id: users.id, name: users.name, color: users.color }).from(users).orderBy(asc(users.name)),
    central
      .select({ id: memberships.accountId, leftAt: memberships.leftAt, mfa: accounts.totpEnabledAt })
      .from(memberships)
      .innerJoin(accounts, eq(accounts.id, memberships.accountId))
      .where(eq(memberships.householdId, householdId)),
  ]);
  const state = new Map(
    links.map((l) => [l.id, l.leftAt !== null ? 'left' : l.mfa !== null ? 'active' : 'pending'] as const),
  );
  const people: Required<People> = { active: [], left: [], others: [] };
  for (const u of names) {
    const s = state.get(u.id) ?? 'left';
    (s === 'active' ? people.active : s === 'left' ? people.left : people.others).push(u);
  }
  return people;
}

/**
 * Confere o "de quem é" que chega numa gravação. Nulo passa; o valor que já estava gravado passa (esconder o campo
 * não apaga, e quem saiu continua no lançamento antigo); fora isso, só pessoa ativa da Família da sessão.
 * Sem `ctx.people` (testes antigos e worker), vale a regra anterior: a pessoa existe no banco da Família.
 */
export async function checkPerson(ctx: ServiceCtx, tx: Tx, next: string | null, previous?: string | null) {
  if (next === null) return;
  if (ctx.people) {
    const p = await ctx.people(tx);
    if (
      !acceptsPerson(
        p.active.map((u) => u.id),
        next,
        previous,
      )
    ) {
      throw new UserError('Pessoa não encontrada.');
    }
    return;
  }
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, next));
  if (!u) throw new UserError('Pessoa não encontrada.');
}
