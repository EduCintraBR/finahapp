/** Convite de titular pelo comando (EDU-253): criar, listar e revogar. Quem chama é o `convite.ts`. */
import type postgres from 'postgres';
import { newInviteToken, type TitularInviteState } from '../server/titular-invites';
import { lockSlots, MAX_HOUSEHOLDS, occupiedSlots, signupFacts } from './requests';

export const TITULAR_INVITE_HOURS = 72;

const audit = (tx: postgres.TransactionSql, action: string, inviteId: string) => tx`
  INSERT INTO admin_audit (action, detail)
  VALUES (${action}, jsonb_build_object('inviteId', ${inviteId}::uuid, 'via', 'command'))`;

/** O convite aberto já ocupa vaga. `null` = as 10 vagas estão ocupadas. O token só existe neste retorno. */
export async function createTitularInvite(sql: postgres.Sql) {
  const { token, tokenHash } = newInviteToken();
  return sql.begin(async (tx) => {
    await lockSlots(tx);
    const occupied = await occupiedSlots(tx);
    if (occupied >= MAX_HOUSEHOLDS) return null;
    const [invite] = await tx<{ id: string; expiresAt: Date }[]>`
      INSERT INTO invites (token_hash, kind, expires_at)
      VALUES (${tokenHash}, 'titular', clock_timestamp() + make_interval(hours => ${TITULAR_INVITE_HOURS}))
      RETURNING id, expires_at AS "expiresAt"`;
    await audit(tx, 'titular_invite_created', invite!.id);
    return { ...invite!, token, occupied: occupied + 1 };
  });
}

/** Do mais novo para o mais antigo. Sem token, hash, nome nem e-mail. */
export async function listTitularInvites(sql: postgres.Sql) {
  const invites = (await signupFacts(sql))
    .map(({ id, createdAt, expiresAt, stage }) => ({ id, createdAt, expiresAt, state: stage.state }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { invites, occupied: await occupiedSlots(sql) };
}

/**
 * Só revoga convite aberto. A trava das vagas é a mesma do aceite: ou a pessoa usa o convite, ou ele é revogado.
 * Fora disso, devolve a situação em que ele está (`not_found` = não é um convite de titular).
 */
export async function revokeTitularInvite(
  sql: postgres.Sql,
  id: string,
): Promise<{ revoked: true } | { revoked: false; state: TitularInviteState['state'] | 'not_found' }> {
  return sql.begin(async (tx) => {
    await lockSlots(tx);
    const revoked = await tx`
      UPDATE invites
         SET revoked_at = clock_timestamp()
       WHERE id = ${id}
         AND kind = 'titular'
         AND used_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > clock_timestamp()
       RETURNING id`;
    if (revoked.length === 1) {
      await audit(tx, 'titular_invite_revoked', id);
      return { revoked: true };
    }
    const invite = (await signupFacts(tx)).find((i) => i.id === id);
    return { revoked: false, state: invite?.stage.state ?? 'not_found' };
  });
}
