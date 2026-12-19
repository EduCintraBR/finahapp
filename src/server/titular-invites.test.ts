import { describe, expect, it } from 'vitest';
import { HOUSEHOLD_MIGRATE_LOCK_KEY } from '@/db/migrate-lock';
import {
  hashInviteToken,
  newInviteToken,
  parseInviteToken,
  titularInviteState,
  type TitularInviteFacts,
  VACANCY_LOCK_KEY,
} from './titular-invites';

describe('token do convite de titular', () => {
  const { token, tokenHash } = newInviteToken();

  it('nasce com 32 bytes aleatórios; o hash não contém o token', () => {
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(newInviteToken().token).not.toBe(token);
    expect(tokenHash).toBe(hashInviteToken(token));
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([token, `  ${token}\n`, `https://app.example/convite#${token}`, `#${token} `])(
    'aceita o código puro e o link colado (%#)',
    (pasted) => expect(parseInviteToken(pasted)).toBe(token),
  );

  it.each([
    '',
    'abc',
    `https://app.example/convite?token=${token}`,
    `?token=${token}`,
    `https://app.example/convite?token=${token}#`,
    `${token}x`,
    token.slice(1),
  ])('recusa formato errado e token fora do # (%#)', (pasted) => expect(parseInviteToken(pasted)).toBeNull());
});

describe('situação do convite de titular', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
  const base: TitularInviteFacts = {
    usedAt: null,
    usedByAccountId: null,
    revokedAt: null,
    expiresAt: hours(1),
    signupDeletedAt: null,
    mfaEnabled: false,
    householdStatus: null,
  };
  const used = { usedAt: hours(-80), usedByAccountId: 'conta' };

  it.each<[string, Partial<TitularInviteFacts>, object]>([
    ['aberto', {}, { state: 'open' }],
    ['vence agora', { expiresAt: now }, { state: 'expired' }],
    ['revogado e vencido', { revokedAt: hours(-1), expiresAt: hours(-1) }, { state: 'revoked' }],
    ['falta o 2FA, mesmo depois do prazo', used, { state: 'awaiting_mfa', deadline: hours(-8) }],
    ['2FA ligado, sem Família', { ...used, mfaEnabled: true }, { state: 'awaiting_household' }],
    ['Família em criação', { ...used, householdStatus: 'provisioning' }, { state: 'awaiting_household' }],
    ['Família ativa', { ...used, householdStatus: 'active' }, { state: 'with_household' }],
    ['Família bloqueada', { ...used, householdStatus: 'blocked' }, { state: 'with_household' }],
    ['Família em exclusão', { ...used, householdStatus: 'deleting' }, { state: 'with_household' }],
    ['Família excluída', { ...used, householdStatus: 'deleted' }, { state: 'used' }],
    [
      'caso não previsto cai no histórico',
      { ...used, householdStatus: 'desconhecido' as TitularInviteFacts['householdStatus'] },
      { state: 'used' },
    ],
    ['conta apagada', { usedAt: hours(-1) }, { state: 'used' }],
    ['cadastro apagado na limpeza', { usedAt: hours(-1), signupDeletedAt: now }, { state: 'signup_deleted' }],
  ])('%s', (_name, facts, expected) => {
    expect(titularInviteState({ ...base, ...facts }, now)).toEqual(expected);
  });
});

it('a trava das vagas não é a trava do migrate das Famílias', () => {
  expect(VACANCY_LOCK_KEY).not.toEqual(HOUSEHOLD_MIGRATE_LOCK_KEY);
});
