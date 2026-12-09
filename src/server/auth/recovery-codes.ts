/**
 * Códigos de recuperação do 2FA: 10 códigos de uso único ("abcd-efgh") para entrar sem o celular. O texto puro
 * aparece uma única vez, na hora de gerar; o banco guarda só `v2:` + HMAC-SHA256 do código normalizado, com a
 * chave própria dos códigos (`deriveRecoveryKey`, derivada do AUTH_SECRET).
 *
 * Formato anterior (sem prefixo): ainda aceito na conferência, para quem não gerou códigos novos. Ajustes mostra
 * um aviso enquanto houver código nesse formato.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { base32Encode } from './totp';

export const RECOVERY_CODE_COUNT = 10;

const V2 = 'v2:';

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z2-7]/g, '');
}

/** Valor guardado no banco para um código (formato atual). */
export function hashRecoveryCode(code: string, key: Buffer): string {
  if (key.length !== 32) throw new Error('Chave dos códigos de recuperação inválida.');
  return V2 + createHmac('sha256', key).update(normalizeRecoveryCode(code)).digest('hex');
}

/** Valor no formato anterior: só para conferir códigos gerados antes do formato atual. */
export function legacyRecoveryCodeHash(code: string): string {
  return createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
}

/** O valor guardado está no formato anterior (o usuário deveria gerar códigos novos). */
export function isLegacyRecoveryHash(stored: string): boolean {
  return !stored.startsWith(V2);
}

export function generateRecoveryCodes(
  key: Buffer,
  count = RECOVERY_CODE_COUNT,
): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: count }, () => {
    const raw = base32Encode(randomBytes(5)).toLowerCase(); // 8 caracteres
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  });
  return { codes, hashes: codes.map((c) => hashRecoveryCode(c, key)) };
}

/** Parece código de recuperação (8 letras/dígitos base32), e não código de 6 dígitos do app. */
export function looksLikeRecoveryCode(code: string): boolean {
  return normalizeRecoveryCode(code).length === 8;
}
