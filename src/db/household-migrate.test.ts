import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertHouseholdDatabaseName,
  formatHouseholdError,
  HOUSEHOLD_SCHEMA_TABLES,
  type HouseholdGrantsReport,
  type HouseholdMigrationReport,
  type HouseholdTarget,
  migrateHouseholds,
  MigrationStepError,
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
        if (failing.has(h.dbName)) {
          const pgErr = Object.assign(new Error(`relation "users" already exists em ${h.dbName}`), {
            code: '42P07',
            detail: 'Key (email)=(segredo-linha@example.com) already exists.',
          });
          throw new MigrationStepError('0012_nova', pgErr);
        }
      },
      recordSchemaVersion: async (id: string, v: string) => {
        versions.set(id, v);
      },
    },
  };
}

describe('assertHouseholdDatabaseName (E1)', () => {
  it.each(['hh_aaaaaaaaaaaa', 'finah', 'familia_1'])('aceita nome válido %s', (name) => {
    expect(assertHouseholdDatabaseName(name)).toBe(name);
  });

  it.each(['postgres', 'template0', 'template1', 'finah_central', 'x; DROP DATABASE y', 'Maiuscula', ''])(
    'recusa nome proibido ou malformado %s',
    (name) => {
      expect(() => assertHouseholdDatabaseName(name)).toThrow('Nome de banco inválido.');
    },
  );

  it('recusa também um centralDb customizado', () => {
    expect(() => assertHouseholdDatabaseName('finah_central_teste', 'finah_central_teste')).toThrow(
      'Nome de banco inválido.',
    );
  });
});

describe('HOUSEHOLD_SCHEMA_TABLES (E2)', () => {
  it('inclui tabelas essenciais do schema da Família (inclusive audit_log)', () => {
    expect(HOUSEHOLD_SCHEMA_TABLES).toContain('users');
    expect(HOUSEHOLD_SCHEMA_TABLES).toContain('transactions');
    expect(HOUSEHOLD_SCHEMA_TABLES).toContain('audit_log');
  });
});

describe('formatHouseholdError (E5)', () => {
  it('extrai migration e code, remove URL, senha, db_name e ignora detail', () => {
    const pgErr = Object.assign(
      new Error(
        'connect failed postgres://finah_provisioner:segredo99@db:5432/hh_privado Key (email)=(v@x.com)',
      ),
      {
        code: '23505',
        detail: 'Key (email)=(dado-da-linha@example.com) already exists.',
      },
    );
    const wrapped = new MigrationStepError(
      '0013_dados',
      Object.assign(new Error('Failed query: SELECT 1'), { cause: pgErr }),
    );
    const formatted = formatHouseholdError(wrapped, ['segredo99', 'hh_privado']);

    expect(formatted.migration).toBe('0013_dados');
    expect(formatted.code).toBe('23505');
    expect(formatted.message).not.toContain('segredo99');
    expect(formatted.message).not.toContain('postgres://');
    expect(formatted.message).not.toContain('hh_privado');
    expect(formatted.message).not.toContain('dado-da-linha@example.com');
    expect(formatted.message).not.toContain('v@x.com');
    expect(formatted.message).not.toContain('Failed query');
  });

  it('classes 22 e 23: sem message (pode trazer valor da linha), só código, migração e restrição', () => {
    const invalid = Object.assign(new Error('invalid input syntax for type integer: "valor-da-linha-22"'), {
      code: '22P02',
    });
    expect(formatHouseholdError(new MigrationStepError('0014_dados', invalid))).toEqual({
      migration: '0014_dados',
      code: '22P02',
      message: 'mensagem omitida',
    });

    const check = Object.assign(new Error('new row for relation "t" violates check constraint "t_x_check"'), {
      code: '23514',
      constraint_name: 't_x_check',
      detail: 'Failing row contains (valor-da-linha-23).',
    });
    expect(formatHouseholdError(new MigrationStepError('0015_dados', check))).toEqual({
      migration: '0015_dados',
      code: '23514',
      message: 'mensagem omitida, restrição t_x_check',
    });

    // Nome de restrição fora do formato de identificador simples também fica de fora.
    const odd = Object.assign(new Error('x'), { code: '23505', constraint_name: 'a b"c' });
    expect(formatHouseholdError(odd).message).toBe('mensagem omitida');
  });

  it('db_name não é segredo: nome de papel e de banco ficam no log; senha e URL continuam fora', () => {
    const err = Object.assign(
      new Error(
        'permission denied for database hh_privado (finah_provisioner) postgres://finah_provisioner:segredo99@db:5432/hh_privado',
      ),
      { code: '42501' },
    );
    const formatted = formatHouseholdError(err, ['segredo99']);
    expect(formatted.message).toBe(
      'permission denied for database hh_privado (finah_provisioner) [REDACTED_URL]',
    );
  });
});

describe('migrateHouseholds (EDU-86a)', () => {
  it('uma Família que falha fica de fora e as outras, antes e depois dela, são migradas', async () => {
    const { deps, calls, versions } = fakeDeps(
      [hh('hh_aaaaaaaaaaaa'), hh('hh_bbbbbbbbbbbb'), hh('hh_cccccccccccc')],
      new Set(['hh_bbbbbbbbbbbb']),
    );
    const lines: string[] = [];
    const report = await migrateHouseholds({ ...deps, log: (l) => lines.push(l) }, '0012_nova');

    expect(calls).toEqual(['hh_aaaaaaaaaaaa', 'hh_bbbbbbbbbbbb', 'hh_cccccccccccc']);
    expect(report.migrated.map((m) => m.householdId)).toEqual(['id-hh_aaaaaaaaaaaa', 'id-hh_cccccccccccc']);
    expect(report.failed).toEqual([
      {
        householdId: 'id-hh_bbbbbbbbbbbb',
        dbName: 'hh_bbbbbbbbbbbb',
        migration: '0012_nova',
        code: '42P07',
        error: 'relation "users" already exists em hh_bbbbbbbbbbbb',
      },
    ]);
    // A que falhou não ganha a versão nova: o app a vê fora da versão e mostra "Em manutenção".
    expect(Object.fromEntries(versions)).toEqual({
      'id-hh_aaaaaaaaaaaa': '0012_nova',
      'id-hh_cccccccccccc': '0012_nova',
    });
    // E5: log tem id, migration e code, sem detail. O db_name não é segredo: fica como veio na mensagem.
    const logText = lines.join('\n');
    expect(logText).toContain('household=id-hh_bbbbbbbbbbbb');
    expect(logText).toContain('migration=0012_nova');
    expect(logText).toContain('code=42P07');
    expect(logText).not.toContain('segredo-linha@example.com');
    expect(logText).toContain(' em hh_bbbbbbbbbbbb');
    expect(logText).not.toContain('[REDACTED]');
  });

  it('a 1ª Família falhar não impede a última', async () => {
    const { deps, versions } = fakeDeps(
      [hh('hh_aaaaaaaaaaaa'), hh('hh_cccccccccccc')],
      new Set(['hh_aaaaaaaaaaaa']),
    );
    const report = await migrateHouseholds(deps, '0012_nova');
    expect(report.migrated.map((m) => m.dbName)).toEqual(['hh_cccccccccccc']);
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
    expect(report.migrated.map((m) => m.dbName)).toEqual(['hh_cccccccccccc']);
    expect(report.failed.map((f) => f.householdId)).toEqual(['id-hh_aaaaaaaaaaaa']);
  });

  it('db_name reservado (incluindo finah_central) ou malformado não chega a conectar (E1)', async () => {
    const { deps, calls } = fakeDeps(
      [hh('postgres'), hh('template0'), hh('template1'), hh('finah_central'), hh('x; DROP DATABASE y')],
      new Set(),
    );
    const report = await migrateHouseholds(deps, '0012_nova');
    expect(calls).toEqual([]);
    expect(report.failed).toHaveLength(5);
    expect(report.failed.every((f) => f.error === 'Nome de banco inválido.')).toBe(true);
  });
});

describe('runHouseholdsCli (EDU-86a)', () => {
  afterEach(() => vi.restoreAllMocks());

  const migrateReport = (failed: HouseholdMigrationReport['failed']): HouseholdMigrationReport => ({
    version: '0012_nova',
    migrated: [{ householdId: 'id-a', dbName: 'hh_aaaaaaaaaaaa' }],
    failed,
  });

  const grantsReport = (failed: HouseholdGrantsReport['failed']): HouseholdGrantsReport => ({
    applied: [{ householdId: 'id-a', dbName: 'hh_aaaaaaaaaaaa' }],
    failed,
  });

  it('passo inválido sai com 64', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runHouseholdsCli('outro', { DATABASE_URL: 'postgres://u:p@db/finah' })).toBe(64);
    expect(await runHouseholdsCli(undefined, { DATABASE_URL: 'postgres://u:p@db/finah' })).toBe(64);
  });

  it('migrate: sai com 0 quando todas migraram', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(
      await runHouseholdsCli(
        'migrate',
        { DATABASE_URL: 'postgres://u:p@db/finah' },
        {
          migrate: async () => migrateReport([]),
        },
      ),
    ).toBe(0);
  });

  it('migrate: sai com 1 e lista pelo id da Família quando alguma falhou (E3)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runHouseholdsCli(
      'migrate',
      { DATABASE_URL: 'postgres://u:p@db/finah' },
      {
        migrate: async () =>
          migrateReport([
            {
              householdId: 'hh-id-42',
              dbName: 'hh_bbbbbbbbbbbb',
              migration: '0012_nova',
              code: '42P07',
              error: 'erro',
            },
          ]),
      },
    );
    expect(code).toBe(1);
    expect(err).toHaveBeenCalledWith('[households] 1 Família(s) em manutenção: hh-id-42.');
  });

  it('grants: sai com 0 quando todas passam e com 1 listando ids quando falha', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(
      await runHouseholdsCli(
        'grants',
        { DATABASE_URL: 'postgres://u:p@db/finah' },
        {
          grants: async () => grantsReport([]),
        },
      ),
    ).toBe(0);

    expect(
      await runHouseholdsCli(
        'grants',
        { DATABASE_URL: 'postgres://u:p@db/finah' },
        {
          grants: async () =>
            grantsReport([
              {
                householdId: 'hh-id-7',
                dbName: 'hh_x',
                migration: '-',
                code: 'UNKNOWN',
                error: 'faltou tabela',
              },
            ]),
        },
      ),
    ).toBe(1);
    expect(err).toHaveBeenCalledWith('[households] grants falhou em 1 Família(s): hh-id-7.');
  });

  it('prepare: usa o runner próprio, sai com 0 quando todas passam e com 1 listando ids quando falha', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const grants = vi.fn(async () => grantsReport([]));
    expect(
      await runHouseholdsCli(
        'prepare',
        { DATABASE_URL: 'postgres://u:p@db/finah' },
        { prepare: async () => grantsReport([]), grants },
      ),
    ).toBe(0);
    expect(grants).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[households] prepare: privilégios aplicados em 1 Família(s).');

    expect(
      await runHouseholdsCli(
        'prepare',
        { DATABASE_URL: 'postgres://u:p@db/finah' },
        {
          prepare: async () =>
            grantsReport([
              { householdId: 'hh-id-9', dbName: 'hh_y', migration: '-', code: 'UNKNOWN', error: 'erro' },
            ]),
        },
      ),
    ).toBe(1);
    expect(err).toHaveBeenCalledWith('[households] prepare falhou em 1 Família(s): hh-id-9.');
  });

  it('sem DATABASE_URL sai com 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runHouseholdsCli('migrate', {}, { migrate: async () => migrateReport([]) })).toBe(1);
  });

  it('erro geral (central fora do ar) sai com 1 sem a senha nem a URL na mensagem (E5)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runHouseholdsCli(
      'migrate',
      { DATABASE_URL: 'postgres://u:segredo123@db:5432/finah' },
      {
        migrate: async () => {
          throw new Error('falhou em postgres://u:segredo123@db:5432/finah com segredo123');
        },
      },
    );
    expect(code).toBe(1);
    const logged = String(err.mock.calls[0]?.[0]);
    expect(logged).not.toContain('segredo123');
    expect(logged).not.toContain('postgres://');
  });
});
