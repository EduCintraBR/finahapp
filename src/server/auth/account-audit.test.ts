import { describe, expect, it } from 'vitest';
import { accountAuditAfterSchema } from './account-audit';

describe('accountAuditAfterSchema', () => {
  it.each([
    { mfa: 'enabled' },
    { mfa: 'authenticator_changed' },
    { mfa: 'recovery_codes_regenerated' },
    { mfa: 'recovery_code_used', remaining: 0 },
    { mfa: 'recovery_code_used', remaining: 9 },
    { mfa: 'reset_by_operator' },
    { security: 'password_changed' },
    { security: 'logout_everywhere' },
    { signup: 'invite_accepted' },
  ])('aceita marcador fechado: %j', (value) => {
    expect(accountAuditAfterSchema.parse(value)).toEqual(value);
  });

  it.each([
    { mfa: 'recovery_code_used' },
    { mfa: 'recovery_code_used', remaining: -1 },
    { mfa: 'recovery_code_used', remaining: 1.5 },
    { mfa: 'enabled', remaining: 1 },
    { mfa: 'outro' },
    { mfa: 'reset_by_operator', email: 'a@b.test' },
    { security: 'outro' },
    { security: 'password_changed', passwordHash: 'hash' },
    { security: 'logout_everywhere', email: 'a@b.test' },
    { mfa: 'enabled', totpSecret: 'v1:segredo' },
    { signup: 'outro' },
    { signup: 'invite_accepted', email: 'a@b.test' },
    { before: { password: 'x' } },
  ])('recusa campo fora da lista fechada: %j', (value) => {
    expect(() => accountAuditAfterSchema.parse(value)).toThrow();
  });
});
