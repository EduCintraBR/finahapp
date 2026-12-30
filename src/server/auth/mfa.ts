/**
 * 2FA obrigatório (D64): TOTP de app autenticador + códigos de recuperação de uso único.
 * Os segredos ficam cifrados (secret-box), os códigos de recuperação só como HMAC (recovery-codes.ts), e cada
 * código de 6 dígitos vale uma vez só (totp_last_step). Toda mudança grava account_audit na mesma transação central.
 */
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts } from '@/db/central-schema';
import { recordAccountAudit } from './account-audit';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  isLegacyRecoveryHash,
  legacyRecoveryCodeHash,
  looksLikeRecoveryCode,
} from './recovery-codes';
import { open, seal } from './secret-box';
import { generateTotpSecret, otpauthUri, verifyTotp } from './totp';

export type MfaState = {
  id: string;
  email: string;
  totpSecret: string | null;
  totpPendingSecret: string | null;
  totpEnabledAt: Date | null;
  totpLastStep: number | null;
  pendingRecoveryCodeHashes: string[];
};

export const mfaColumns = {
  id: accounts.id,
  email: accounts.email,
  totpSecret: accounts.totpSecret,
  totpPendingSecret: accounts.totpPendingSecret,
  totpEnabledAt: accounts.totpEnabledAt,
  totpLastStep: accounts.totpLastStep,
  pendingRecoveryCodeHashes: accounts.pendingRecoveryCodeHashes,
};

export type Enrollment = { secret: string; otpauthUri: string; recoveryCodes: string[] };

/** `key`: cifra do segredo do autenticador; `recoveryKey`: códigos de recuperação (secret-box.ts). */
export type MfaKeys = { key: Buffer; recoveryKey: Buffer };

export type MfaDeps = MfaKeys & { nowMs: number };

/**
 * Prepara um autenticador novo (pendente até o 1º código confirmar). `withRecoveryCodes`: no 1º cadastro também
 * gera os códigos de recuperação (que só passam a valer junto com o autenticador).
 */
export async function startEnrollment(
  db: AnyCentralDB,
  user: { id: string; email: string },
  keys: MfaKeys,
  withRecoveryCodes: boolean,
): Promise<Enrollment> {
  const secret = generateTotpSecret();
  const recovery = withRecoveryCodes ? generateRecoveryCodes(keys.recoveryKey) : { codes: [], hashes: [] };
  await db
    .update(accounts)
    .set({ totpPendingSecret: seal(secret, keys.key), pendingRecoveryCodeHashes: recovery.hashes })
    .where(eq(accounts.id, user.id));
  return { secret, otpauthUri: otpauthUri(secret, user.email), recoveryCodes: recovery.codes };
}

/** Confere o 2º fator de quem já tem autenticador: código do app (sem reuso) ou um código de recuperação. */
export async function verifyActiveFactor(
  db: AnyCentralDB,
  user: MfaState,
  code: string,
  deps: MfaDeps,
): Promise<boolean> {
  if (!user.totpEnabledAt || !user.totpSecret) return false;
  if (looksLikeRecoveryCode(code)) {
    const hash = hashRecoveryCode(code, deps.recoveryKey);
    const legacy = legacyRecoveryCodeHash(code);
    return db.transaction(async (tx) => {
      // confere e remove na mesma instrução (nos dois formatos): dois logins simultâneos não usam o mesmo código
      const used = await tx
        .update(accounts)
        .set({
          recoveryCodeHashes: sql`array_remove(array_remove(${accounts.recoveryCodeHashes}, ${hash}), ${legacy})`,
        })
        .where(
          and(
            eq(accounts.id, user.id),
            sql`(${hash} = any(${accounts.recoveryCodeHashes}) or ${legacy} = any(${accounts.recoveryCodeHashes}))`,
          ),
        )
        .returning({ left: accounts.recoveryCodeHashes });
      if (used.length === 0) return false;
      await recordAccountAudit(tx, {
        accountId: user.id,
        action: 'UPDATE',
        after: { mfa: 'recovery_code_used', remaining: used[0]!.left.length },
      });
      return true;
    });
  }
  const secret = open(user.totpSecret, deps.key);
  if (!secret) return false;
  const step = verifyTotp(secret, code, deps.nowMs, user.totpLastStep);
  if (step === null) return false;
  const saved = await db
    .update(accounts)
    .set({ totpLastStep: step })
    .where(and(eq(accounts.id, user.id), or(isNull(accounts.totpLastStep), lt(accounts.totpLastStep, step))))
    .returning({ id: accounts.id });
  return saved.length > 0;
}

/** Confirma o autenticador pendente com o 1º código: ele passa a ser o ativo. */
export async function confirmEnrollment(
  db: AnyCentralDB,
  user: MfaState,
  code: string,
  deps: MfaDeps,
): Promise<boolean> {
  if (!user.totpPendingSecret) return false;
  const secret = open(user.totpPendingSecret, deps.key);
  if (!secret) return false;
  const step = verifyTotp(secret, code, deps.nowMs);
  if (step === null) return false;
  const firstTime = !user.totpEnabledAt;
  return db.transaction(async (tx) => {
    const done = await tx
      .update(accounts)
      .set({
        totpSecret: user.totpPendingSecret,
        totpPendingSecret: null,
        totpEnabledAt: new Date(deps.nowMs),
        totpLastStep: step,
        // trocar de autenticador mantém os códigos de recuperação; o 1º cadastro ativa os gerados com ele
        ...(user.pendingRecoveryCodeHashes.length > 0
          ? { recoveryCodeHashes: user.pendingRecoveryCodeHashes, pendingRecoveryCodeHashes: [] }
          : {}),
      })
      .where(and(eq(accounts.id, user.id), eq(accounts.totpPendingSecret, user.totpPendingSecret!)))
      .returning({ id: accounts.id });
    if (done.length === 0) return false;
    await recordAccountAudit(tx, {
      accountId: user.id,
      action: 'UPDATE',
      after: { mfa: firstTime ? 'enabled' : 'authenticator_changed' },
    });
    return true;
  });
}

export async function loadMfaState(db: AnyCentralDB, userId: string): Promise<MfaState | null> {
  const [u] = await db
    .select(mfaColumns)
    .from(accounts)
    .where(and(eq(accounts.id, userId), eq(accounts.status, 'active')));
  return u ?? null;
}

/** Novos códigos de recuperação (os antigos deixam de valer). */
export async function replaceRecoveryCodes(
  db: AnyCentralDB,
  userId: string,
  recoveryKey: Buffer,
): Promise<string[]> {
  const { codes, hashes } = generateRecoveryCodes(recoveryKey);
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(accounts)
      .set({ recoveryCodeHashes: hashes })
      .where(and(eq(accounts.id, userId), eq(accounts.status, 'active')))
      .returning({ id: accounts.id });
    if (updated.length === 0) throw new Error('Conta indisponível.');
    await recordAccountAudit(tx, {
      accountId: userId,
      action: 'UPDATE',
      after: { mfa: 'recovery_codes_regenerated' },
    });
  });
  return codes;
}

/**
 * Resumo para Ajustes › Segurança: desde quando o 2FA está ativo, quantos códigos sobram e se algum ainda está no
 * formato anterior (aviso para gerar novos). Os valores guardados não saem daqui.
 */
export async function recoveryCodesSummary(
  db: AnyCentralDB,
  userId: string,
): Promise<{ enabledAt: Date | null; count: number; legacy: boolean } | null> {
  const [u] = await db
    .select({ enabledAt: accounts.totpEnabledAt, codes: accounts.recoveryCodeHashes })
    .from(accounts)
    .where(eq(accounts.id, userId));
  if (!u) return null;
  return { enabledAt: u.enabledAt, count: u.codes.length, legacy: u.codes.some(isLegacyRecoveryHash) };
}
