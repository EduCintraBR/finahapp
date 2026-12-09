/**
 * 2FA obrigatório (D64): TOTP de app autenticador + códigos de recuperação de uso único.
 * Os segredos ficam cifrados (secret-box), os códigos de recuperação só como HMAC (recovery-codes.ts), e cada
 * código de 6 dígitos vale uma vez só (totp_last_step). Toda mudança grava audit_log.
 */
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { AnyDB } from '@/db/client';
import { users } from '@/db/schema';
import { audit } from '../audit';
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
  id: users.id,
  email: users.email,
  totpSecret: users.totpSecret,
  totpPendingSecret: users.totpPendingSecret,
  totpEnabledAt: users.totpEnabledAt,
  totpLastStep: users.totpLastStep,
  pendingRecoveryCodeHashes: users.pendingRecoveryCodeHashes,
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
  db: AnyDB,
  user: { id: string; email: string },
  keys: MfaKeys,
  withRecoveryCodes: boolean,
): Promise<Enrollment> {
  const secret = generateTotpSecret();
  const recovery = withRecoveryCodes ? generateRecoveryCodes(keys.recoveryKey) : { codes: [], hashes: [] };
  await db
    .update(users)
    .set({ totpPendingSecret: seal(secret, keys.key), pendingRecoveryCodeHashes: recovery.hashes })
    .where(eq(users.id, user.id));
  return { secret, otpauthUri: otpauthUri(secret, user.email), recoveryCodes: recovery.codes };
}

/** Confere o 2º fator de quem já tem autenticador: código do app (sem reuso) ou um código de recuperação. */
export async function verifyActiveFactor(
  db: AnyDB,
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
        .update(users)
        .set({
          recoveryCodeHashes: sql`array_remove(array_remove(${users.recoveryCodeHashes}, ${hash}), ${legacy})`,
        })
        .where(
          and(
            eq(users.id, user.id),
            sql`(${hash} = any(${users.recoveryCodeHashes}) or ${legacy} = any(${users.recoveryCodeHashes}))`,
          ),
        )
        .returning({ left: users.recoveryCodeHashes });
      if (used.length === 0) return false;
      await audit(tx, {
        userId: user.id,
        entity: 'users',
        entityId: user.id,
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
    .update(users)
    .set({ totpLastStep: step })
    .where(and(eq(users.id, user.id), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id });
  return saved.length > 0;
}

/** Confirma o autenticador pendente com o 1º código: ele passa a ser o ativo. */
export async function confirmEnrollment(
  db: AnyDB,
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
      .update(users)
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
      .where(and(eq(users.id, user.id), eq(users.totpPendingSecret, user.totpPendingSecret!)))
      .returning({ id: users.id });
    if (done.length === 0) return false;
    await audit(tx, {
      userId: user.id,
      entity: 'users',
      entityId: user.id,
      action: 'UPDATE',
      after: { mfa: firstTime ? 'enabled' : 'authenticator_changed' },
    });
    return true;
  });
}

export async function loadMfaState(db: AnyDB, userId: string): Promise<MfaState | null> {
  const [u] = await db.select(mfaColumns).from(users).where(eq(users.id, userId));
  return u ?? null;
}

/** Novos códigos de recuperação (os antigos deixam de valer). */
export async function replaceRecoveryCodes(
  db: AnyDB,
  userId: string,
  recoveryKey: Buffer,
): Promise<string[]> {
  const { codes, hashes } = generateRecoveryCodes(recoveryKey);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ recoveryCodeHashes: hashes }).where(eq(users.id, userId));
    await audit(tx, {
      userId,
      entity: 'users',
      entityId: userId,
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
  db: AnyDB,
  userId: string,
): Promise<{ enabledAt: Date | null; count: number; legacy: boolean } | null> {
  const [u] = await db
    .select({ enabledAt: users.totpEnabledAt, codes: users.recoveryCodeHashes })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) return null;
  return { enabledAt: u.enabledAt, count: u.codes.length, legacy: u.codes.some(isLegacyRecoveryHash) };
}
