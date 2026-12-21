import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CentralTx } from '@/db/central-client';
import { accountAudit } from '@/db/central-schema';

export const accountAuditAfterSchema = z.union([
  z
    .object({
      mfa: z.enum(['enabled', 'authenticator_changed', 'recovery_codes_regenerated', 'recovery_codes_saved']),
    })
    .strict(),
  z
    .object({
      mfa: z.literal('recovery_code_used'),
      remaining: z.number().int().min(0),
    })
    .strict(),
  // Só pelo comando manual do docs/GUIA.md (Segurança); o app nunca grava este valor.
  z.object({ mfa: z.literal('reset_by_operator') }).strict(),
  z.object({ security: z.enum(['password_changed', 'logout_everywhere']) }).strict(),
  z.object({ signup: z.enum(['invite_accepted', 'session_started']) }).strict(),
]);

export type AccountAuditAfter = z.infer<typeof accountAuditAfterSchema>;
export type AccountAuditAction = 'INSERT' | 'UPDATE';

/**
 * Grava um evento de segurança da conta em `account_audit` na mesma transação central da mudança em `accounts`.
 * A lista fechada (`accountAuditAfterSchema`) impede que senha, hash, segredo/código ou e-mail entrem no registro.
 * Usa lista explícita das 3 colunas permitidas (`account_id`, `action`, `after`): o `finah_app` não tem INSERT
 * em `id` nem `created_at`, e o Drizzle incluiria ambas com `default` se usássemos `tx.insert(...).values(...)`.
 */
export async function recordAccountAudit(
  tx: CentralTx,
  entry: {
    accountId: string;
    action: AccountAuditAction;
    after: AccountAuditAfter;
  },
) {
  const after = accountAuditAfterSchema.parse(entry.after);
  await tx.execute(
    sql`INSERT INTO ${accountAudit} (${sql.identifier(accountAudit.accountId.name)}, ${sql.identifier(accountAudit.action.name)}, ${sql.identifier(accountAudit.after.name)}) VALUES (${entry.accountId}::uuid, ${entry.action}, ${JSON.stringify(after)}::jsonb)`,
  );
}
