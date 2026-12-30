import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

  it('finah_app não apaga nada no central (EDU-104)', () => {
    expect(CENTRAL_GRANTS.filter((g) => g.privilege === 'DELETE')).toEqual([]);
  });

  it('nenhum código do produto apaga de accounts ou memberships: o app não tem essa permissão (EDU-104)', () => {
    const deletes =
      /delete\s+from\s+(only\s+)?("?public"?\.)?"?(accounts|memberships)\b|\.delete\(\s*(\w+\.)?(accounts|memberships)\b/i;
    for (const sample of [
      'DELETE FROM accounts',
      'delete from "public"."memberships"',
      'db.delete(accounts)',
      'tx.delete(central.memberships)',
    ]) {
      expect(sample).toMatch(deletes);
    }
    const files = ['src', 'scripts'].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(ts|tsx|mjs|js|sh|sql)$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f) => join(dir, f)),
    );
    expect(files.length).toBeGreaterThan(100);
    // Lista fechada, caminhos exatos: limpeza de linhas fictícias em stack descartável, rodando como superusuário
    // do banco da stack; fora do papel finah_app; nunca em src/. Mudar esta lista exige GO do Arquiteto.
    const LIMPEZA_FICTICIA = ['scripts/ensaio-fase-1.sh', 'scripts/smoke-provisioner.sh'];
    for (const f of LIMPEZA_FICTICIA) {
      expect(existsSync(f)).toBe(true);
      expect(f.startsWith('src/')).toBe(false);
    }
    // Fora dela, só a limpeza das 72 h (EDU-105) apaga conta, sempre como `finah_provisioner` (nunca `finah_app`).
    expect(files.filter((f) => deletes.test(readFileSync(f, 'utf8'))).sort()).toEqual([
      ...LIMPEZA_FICTICIA,
      'src/provisioner/requests.ts',
    ]);
    const deletesMemberships =
      /delete\s+from\s+(only\s+)?("?public"?\.)?"?memberships\b|\.delete\(\s*(\w+\.)?memberships\b/i;
    expect(files.filter((f) => deletesMemberships.test(readFileSync(f, 'utf8'))).sort()).toEqual(
      LIMPEZA_FICTICIA,
    );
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

describe('migração 0004 do central (EDU-104)', () => {
  it('termina com o mesmo SQL dos gatilhos que a conferência do catálogo já conhece', () => {
    const migration = readFileSync('drizzle-central/0004_convites_e_criacao_familia.sql', 'utf8');
    const triggers = readFileSync('tests/postgres/fixtures/central-optional-triggers.sql', 'utf8');
    expect(triggers).toContain('CREATE TRIGGER');
    expect(migration.endsWith(`--> statement-breakpoint\n${triggers}`)).toBe(true);
  });
});
