import { describe, expect, it } from 'vitest';
import {
  assertDatabaseName,
  CENTRAL_GRANTS,
  createRestrictedDatabase,
  grantStatement,
  restrictSystemDatabases,
} from './central';
import type { SqlExecutor } from './roles';

function fakeSql(exists: boolean) {
  const calls: string[] = [];
  const sql = {
    unsafe: async (query: string) => {
      calls.push(query);
      return query.startsWith('SELECT EXISTS') ? [{ exists }] : [];
    },
  } as unknown as SqlExecutor;
  return { sql, calls };
}

describe('createRestrictedDatabase (EDU-80)', () => {
  it('cria a partir do template0 e tira o CONNECT de PUBLIC logo depois', async () => {
    const { sql, calls } = fakeSql(false);
    expect(await createRestrictedDatabase(sql, 'hh_0123456789ab')).toEqual({ created: true });
    expect(calls.slice(1)).toEqual([
      'CREATE DATABASE "hh_0123456789ab" TEMPLATE template0',
      'REVOKE ALL ON DATABASE "hh_0123456789ab" FROM PUBLIC',
    ]);
  });

  it('banco já existente: não recria, mas reaplica o REVOKE', async () => {
    const { sql, calls } = fakeSql(true);
    expect(await createRestrictedDatabase(sql, 'finah_central')).toEqual({ created: false });
    expect(calls.slice(1)).toEqual(['REVOKE ALL ON DATABASE "finah_central" FROM PUBLIC']);
  });

  it('recusa nome fora do padrão antes de tocar no banco', async () => {
    for (const name of [
      '',
      'Finah',
      'a-b',
      'x"; DROP',
      '1abc',
      'a'.repeat(64),
      'postgres',
      'template0',
      'template1',
    ]) {
      const { sql, calls } = fakeSql(false);
      await expect(createRestrictedDatabase(sql, name)).rejects.toThrow('Nome de banco inválido.');
      expect(calls).toEqual([]);
    }
    expect(assertDatabaseName('hh_0123456789ab')).toBe('hh_0123456789ab');
  });

  it('restrictSystemDatabases tira CONNECT e TEMPORARY de PUBLIC em postgres e template1', async () => {
    const { sql, calls } = fakeSql(true);
    await restrictSystemDatabases(sql);
    expect(calls).toEqual([
      'REVOKE CONNECT, TEMPORARY ON DATABASE "postgres" FROM PUBLIC',
      'REVOKE CONNECT, TEMPORARY ON DATABASE "template1" FROM PUBLIC',
    ]);
  });
});

describe('CENTRAL_GRANTS (condição C1)', () => {
  it('finah_app não tem nada em admin_users nem admin_audit e só lê households', () => {
    const app = CENTRAL_GRANTS.filter((g) => g.role === 'finah_app');
    expect(app.filter((g) => g.table.startsWith('admin_'))).toEqual([]);
    expect(app.filter((g) => g.table === 'households').map((g) => g.privilege)).toEqual(['SELECT']);
  });

  it('finah_admin só faz INSERT em admin_audit, sem id nem created_at', () => {
    const audit = CENTRAL_GRANTS.filter((g) => g.table === 'admin_audit');
    expect(audit).toEqual([
      {
        table: 'admin_audit',
        role: 'finah_admin',
        privilege: 'INSERT',
        columns: ['admin_user_id', 'action', 'household_id', 'target_account_id', 'detail'],
      },
    ]);
  });

  it('status da conta: só finah_admin atualiza; finah_app não (EDU-134)', () => {
    const update = (role: string) =>
      CENTRAL_GRANTS.filter((g) => g.table === 'accounts' && g.role === role && g.privilege === 'UPDATE');
    const appUpdate = update('finah_app');
    expect(appUpdate).toHaveLength(1);
    expect(appUpdate[0]?.columns).toBeDefined();
    expect(appUpdate[0]?.columns).not.toContain('status');
    expect(update('finah_admin').map((g) => g.columns)).toEqual([['status']]);
  });

  it('finah_app só muda o status do pedido de exclusão e não grava status, prova nem conclusão ao criar', () => {
    const del = CENTRAL_GRANTS.filter((g) => g.table === 'deletion_requests' && g.role === 'finah_app');
    expect(del.find((g) => g.privilege === 'UPDATE')?.columns).toEqual(['status']);
    expect(del.find((g) => g.privilege === 'INSERT')?.columns).toEqual([
      'kind',
      'household_id',
      'requested_by_account_id',
      'execute_after',
    ]);
  });

  it('monta GRANT de tabela e de coluna com identificadores entre aspas', () => {
    expect(grantStatement({ table: 'households', role: 'finah_app', privilege: 'SELECT' })).toBe(
      'GRANT SELECT ON TABLE "public"."households" TO "finah_app"',
    );
    expect(
      grantStatement({
        table: 'invites',
        role: 'finah_app',
        privilege: 'UPDATE',
        columns: ['used_at', 'revoked_at'],
      }),
    ).toBe('GRANT UPDATE ("used_at", "revoked_at") ON TABLE "public"."invites" TO "finah_app"');
  });
});
