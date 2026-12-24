import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { hashInviteToken } from '../server/titular-invites';
import { createTitularInvite, revokeTitularInvite, TITULAR_INVITE_HOURS } from './invites';

const ID = '00000000-0000-4000-8000-000000000001';

/** Só responde o que cada consulta precisa e guarda a ordem. A regra de verdade é provada em `tests/postgres/`. */
function fakeSql(answer: (query: string) => unknown[]) {
  const calls: { query: string; values: unknown[] }[] = [];
  const tag = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join('?').replace(/\s+/g, ' ').trim();
    calls.push({ query, values });
    return answer(query);
  };
  const sql = Object.assign(tag, { begin: (fn: (tx: unknown) => unknown) => fn(tag) });
  return { sql: sql as unknown as postgres.Sql, calls };
}

describe('convite de titular pelo comando (EDU-253)', () => {
  const withOccupied = (n: number) =>
    fakeSql((query) => {
      if (query.includes('count(*)')) return [{ n }];
      if (query.startsWith('INSERT INTO invites')) return [{ id: ID, expiresAt: new Date(0) }];
      return [];
    });

  it('trava as vagas antes de contar, grava só o hash e não põe o token na auditoria', async () => {
    const { sql, calls } = withOccupied(9);
    const invite = await createTitularInvite(sql);
    expect(invite).toMatchObject({ id: ID, occupied: 10 });

    expect(calls[0]!.query).toContain('pg_advisory_xact_lock');
    const insert = calls.find((c) => c.query.startsWith('INSERT INTO invites'))!;
    expect(insert.values).toEqual([hashInviteToken(invite!.token), TITULAR_INVITE_HOURS]);
    expect(TITULAR_INVITE_HOURS).toBe(72);
    expect(calls.at(-1)!.values).toEqual(['titular_invite_created', ID]);
    expect(JSON.stringify(calls)).not.toContain(invite!.token);
  });

  it('com as 10 vagas ocupadas, recusa sem gravar nada', async () => {
    const { sql, calls } = withOccupied(10);
    expect(await createTitularInvite(sql)).toBeNull();
    expect(calls.some((c) => c.query.startsWith('INSERT'))).toBe(false);
  });

  it('revogar trava as vagas antes da linha e só audita quando revogou', async () => {
    const done = fakeSql((query) => (query.startsWith('UPDATE invites') ? [{ id: ID }] : []));
    expect(await revokeTitularInvite(done.sql, ID)).toEqual({ revoked: true });
    expect(done.calls[0]!.query).toContain('pg_advisory_xact_lock');
    expect(done.calls.at(-1)!.values).toEqual(['titular_invite_revoked', ID]);

    const missing = fakeSql(() => []);
    expect(await revokeTitularInvite(missing.sql, ID)).toEqual({ revoked: false, state: 'not_found' });
    expect(missing.calls.some((c) => c.query.startsWith('INSERT'))).toBe(false);
  });
});
