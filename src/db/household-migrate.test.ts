import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type HouseholdMigrationReport,
  type HouseholdTarget,
  migrateHouseholds,
  runHouseholdsCli,
} from './household-migrate';

const hh = (dbName: string): HouseholdTarget => ({ id: `id-${dbName}`, dbName, schemaVersion: '0001_velha' });

function fakeDeps(households: HouseholdTarget[], failing: Set<string>) {
  const calls: string[] = [];
  const versions = new Map<string, string>();
  return {
    calls,
    versions,
    deps: {
      listHouseholds: async () => households,
      migrateHousehold: async (h: HouseholdTarget) => {
        calls.push(h.dbName);
        if (failing.has(h.dbName)) throw new Error(`relation "users" already exists em ${h.dbName}`);
      },
      recordSchemaVersion: async (id: string, v: string) => {
        versions.set(id, v);
      },
    },
  };
}

describe('migrateHouseholds (EDU-86)', () => {
  it('uma Família que falha fica de fora e as outras, antes e depois dela, são migradas', async () => {
    const { deps, calls, versions } = fakeDeps(
      [hh('hh_aaaaaaaaaaaa'), hh('hh_bbbbbbbbbbbb'), hh('hh_cccccccccccc')],
      new Set(['hh_bbbbbbbbbbbb']),
    );
    const report = await migrateHouseholds(deps, '0012_nova');

    expect(calls).toEqual(['hh_aaaaaaaaaaaa', 'hh_bbbbbbbbbbbb', 'hh_cccccccccccc']);
    expect(report.migrated).toEqual(['hh_aaaaaaaaaaaa', 'hh_cccccccccccc']);
    expect(report.failed).toEqual([
      { dbName: 'hh_bbbbbbbbbbbb', error: 'relation "users" already exists em hh_bbbbbbbbbbbb' },
    ]);
    // A que falhou não ganha a versão nova: o app a vê fora da versão e mostra "Em manutenção".
    expect(Object.fromEntries(versions)).toEqual({
      'id-hh_aaaaaaaaaaaa': '0012_nova',
      'id-hh_cccccccccccc': '0012_nova',
    });
  });

  it('a 1ª Família falhar não impede a última', async () => {
    const { deps, versions } = fakeDeps(
      [hh('hh_aaaaaaaaaaaa'), hh('hh_cccccccccccc')],
      new Set(['hh_aaaaaaaaaaaa']),
    );
    const report = await migrateHouseholds(deps, '0012_nova');
    expect(report.migrated).toEqual(['hh_cccccccccccc']);
    expect([...versions.keys()]).toEqual(['id-hh_cccccccccccc']);
  });

  it('falha ao gravar a versão também conta como falha daquela Família só', async () => {
    const { deps } = fakeDeps([hh('hh_aaaaaaaaaaaa'), hh('hh_cccccccccccc')], new Set());
    const record = deps.recordSchemaVersion;
    deps.recordSchemaVersion = async (id, v) => {
      if (id === 'id-hh_aaaaaaaaaaaa') throw new Error('conexão perdida');
      await record(id, v);
    };
    const report = await migrateHouseholds(deps, '0012_nova');
    expect(report.migrated).toEqual(['hh_cccccccccccc']);
    expect(report.failed.map((f) => f.dbName)).toEqual(['hh_aaaaaaaaaaaa']);
  });

  it('db_name fora do formato não chega a conectar', async () => {
    const { deps, calls } = fakeDeps([hh('postgres'), hh('x; DROP DATABASE y')], new Set());
    const report = await migrateHouseholds(deps, '0012_nova');
    expect(calls).toEqual([]);
    expect(report.failed.map((f) => f.error)).toEqual(['Nome de banco inválido.', 'Nome de banco inválido.']);
  });

  it('passa o erro pelo sanitize (a senha não vai para o log)', async () => {
    const { deps } = fakeDeps([hh('hh_aaaaaaaaaaaa')], new Set(['hh_aaaaaaaaaaaa']));
    const lines: string[] = [];
    const report = await migrateHouseholds({ ...deps, log: (l) => lines.push(l) }, 'v', () => 'limpo');
    expect(report.failed[0]?.error).toBe('limpo');
    expect(lines).toEqual(['[households] hh_aaaaaaaaaaaa: falhou, fica em manutenção (limpo).']);
  });
});

describe('runHouseholdsCli (EDU-86)', () => {
  afterEach(() => vi.restoreAllMocks());

  const report = (failed: HouseholdMigrationReport['failed']): HouseholdMigrationReport => ({
    version: '0012_nova',
    migrated: ['hh_aaaaaaaaaaaa'],
    failed,
  });

  it('sai com 0 quando todas migraram', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runHouseholdsCli({ DATABASE_URL: 'postgres://u:p@db/finah' }, async () => report([]))).toBe(
      0,
    );
  });

  it('sai com 1 quando alguma Família falhou, para a publicação parar', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runHouseholdsCli({ DATABASE_URL: 'postgres://u:p@db/finah' }, async () =>
      report([{ dbName: 'hh_bbbbbbbbbbbb', error: 'x' }]),
    );
    expect(code).toBe(1);
    expect(err).toHaveBeenCalledWith('[households] 1 Família(s) em manutenção: hh_bbbbbbbbbbbb.');
  });

  it('sem DATABASE_URL sai com 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runHouseholdsCli({}, async () => report([]))).toBe(1);
  });

  it('erro geral (central fora do ar) sai com 1 sem a senha na mensagem', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runHouseholdsCli({ DATABASE_URL: 'postgres://u:segredo123@db/finah' }, async () => {
      throw new Error('falhou com segredo123');
    });
    expect(code).toBe(1);
    expect(String(err.mock.calls[0]?.[0])).not.toContain('segredo123');
  });
});
