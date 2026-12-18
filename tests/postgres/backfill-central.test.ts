/**
 * Provas em Postgres real da cópia das contas para o central (EDU-81, Famílias F1-2).
 * Cobre todos os requisitos A1–A7 (contrato do Arquiteto + Cibersecurity) e o `--titular` (EDU-148).
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar. Só dados fictícios.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKFILL_CLOSED_KEY,
  backfillCentral,
  copyAccounts,
  describeBackfillError,
  FOUNDING_HOUSEHOLD_ID,
  LOGIN_COLUMNS,
  registerHousehold,
  runBackfillCli,
  verifyBackfill,
} from '@/db/backfill-central';
import { SYSTEM_DATABASES } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { deriveKey, open as openSecret, seal } from '@/server/auth/secret-box';
import { generateTotpSecret, totpCode, totpStep, verifyTotp } from '@/server/auth/totp';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_backfill_central_test';
const FAMILY = 'finah_backfill_family_test';
const TEST_DBS = [CENTRAL, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const FAKE_AUTH_SECRET = randomBytes(32).toString('hex');

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

const PROV_URL = () => urlFor(FAMILY, ROLES.provisioner, PROV_PASS);
const APP_URL = () => urlFor(FAMILY, ROLES.app, APP_PASS);
const OPTS = { centralDbName: CENTRAL };

// Contas fictícias. Bia é mais antiga (titular); Ana é mais nova (cônjuge). Sobrenomes provam que `--conferir` só exibe o 1º nome.
const ANA = '00000000-0000-4000-8000-00000000000a';
const BIA = '00000000-0000-4000-8000-00000000000b';
const CAIO = '00000000-0000-4000-8000-00000000000c';

const ANA_TOTP_PLAIN = generateTotpSecret();
const ANA_TOTP_SEALED = seal(ANA_TOTP_PLAIN, deriveKey(FAKE_AUTH_SECRET));

describe('cópia das contas para o central (EDU-81)', () => {
  let admin: postgres.Sql;
  let family: postgres.Sql;
  let central: postgres.Sql;
  let systemDbsToRestore: string[] = [];

  /** Tudo de `users` (inclui `color` e `updated_at`): prova que a cópia não altera a Família (Fase A). */
  const usersSnapshot = async () =>
    (await family<{ r: string }[]>`SELECT row_to_json(u)::text AS r FROM users u ORDER BY id`).map(
      (x) => x.r,
    );

  /** Campos de login lado a lado em UTC, comparados em JS (independente do sha256 do script). */
  const loginRows = (sql: postgres.Sql, table: 'users' | 'accounts') =>
    sql.begin(async (tx) => {
      await tx`SET LOCAL TimeZone = 'UTC'`;
      const cols = LOGIN_COLUMNS.map((c) =>
        c === 'email' && table === 'users' ? 'lower(email) AS email' : c,
      ).join(', ');
      const rows = await tx.unsafe<{ r: string }[]>(
        `SELECT row_to_json(t)::text AS r FROM (SELECT ${cols} FROM ${table} ORDER BY id) t`,
      );
      return rows.map((x) => x.r);
    });

  const centralCounts = async () =>
    (
      await central<{ households: number; accounts: number; memberships: number; meta: number }[]>`
        SELECT (SELECT count(*)::int FROM households) AS households,
               (SELECT count(*)::int FROM accounts) AS accounts,
               (SELECT count(*)::int FROM memberships) AS memberships,
               (SELECT count(*)::int FROM central_meta) AS meta`
    )[0];

  const EMPTY = { households: 0, accounts: 0, memberships: 0, meta: 0 };

  const resetCentral = async () => {
    await central`DELETE FROM memberships`;
    await central`DELETE FROM accounts`;
    await central`DELETE FROM households`;
    await central`DELETE FROM central_meta`;
  };

  const resetUsers = async () => {
    await family`DELETE FROM users`;
    await family`
      INSERT INTO users (id, name, email, password_hash, color, totp_secret, totp_enabled_at, totp_last_step,
                         recovery_code_hashes, session_version, created_at, updated_at)
      VALUES
        (${ANA}, 'Ana Sobrenome', 'ana@exemplo.test', 'hash-ficticio-ana', 'teal', ${ANA_TOTP_SEALED},
         '2026-03-04 05:06:07.123456+00', 59000001, ARRAY['cod-a1', 'cod-a2'], 3,
         '2026-02-01 10:00:00.654321+00', '2026-03-04 05:06:07.123456+00'),
        (${BIA}, 'Bia Sobrenome', 'bia@exemplo.test', 'hash-ficticio-bia', 'rose', NULL, NULL, NULL,
         '{}', 1, '2026-01-15 09:30:00.000001+00', '2026-01-15 09:30:00.000001+00')
    `;
  };

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    }
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);

    // Banco da Família como na fase 0: migrações e papéis.
    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
    family = postgres(urlFor(FAMILY), { max: 1, onnotice: () => {} });
    await migrate(drizzle(family), { migrationsFolder: 'drizzle' });
    await applyRoles(family, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });

    await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
    await runCentralStep('migrate', PROV_URL(), { dbName: CENTRAL });
    await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    central = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });

    await resetUsers();
  });

  it('EDU-82 · migração 0003 já grava backfill_closed e fecha a cópia logo após o migrate', async () => {
    await expect(registerHousehold(PROV_URL(), OPTS)).rejects.toThrow('backfill_closed');
    await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('backfill_closed');
  });

  afterAll(async () => {
    await family?.end({ timeout: 5 }).catch(() => {});
    await central?.end({ timeout: 5 }).catch(() => {});
    if (admin) {
      for (const db of TEST_DBS) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
      }
      for (const db of systemDbsToRestore) {
        await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${db}" TO PUBLIC`).catch(() => {});
      }
      await admin.end({ timeout: 5 }).catch(() => {});
    }
  });

  describe('A6 · papéis mínimos e credencial por passo', () => {
    beforeAll(resetCentral);

    it('recusa superusuário em todos os passos e troca de papel entre passos 1 e 2', async () => {
      await expect(registerHousehold(urlFor(FAMILY), OPTS)).rejects.toThrow('finah_provisioner');
      await expect(registerHousehold(APP_URL(), OPTS)).rejects.toThrow('finah_provisioner');
      await expect(copyAccounts(urlFor(FAMILY), OPTS)).rejects.toThrow('finah_app');
      await expect(copyAccounts(PROV_URL(), OPTS)).rejects.toThrow('finah_app');
      await expect(verifyBackfill(urlFor(FAMILY), OPTS)).rejects.toThrow('finah_app');
      await expect(verifyBackfill(PROV_URL(), OPTS)).rejects.toThrow('finah_app');
      expect(await centralCounts()).toEqual(EMPTY);
    });

    it('sem a senha do provisioner: passo 1 falha e accounts fica vazio', async () => {
      const badProvUrl = urlFor(FAMILY, ROLES.provisioner, 'senha-errada');
      await expect(
        backfillCentral({ provisionerUrl: badProvUrl, appUrl: APP_URL() }, OPTS),
      ).rejects.toThrow();
      // Mesmo tentando rodar o passo 2 direto sem o passo 1, recusa porque a Família não foi registrada.
      await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('Execute o passo 1 antes');
      expect(await centralCounts()).toEqual(EMPTY);
    });
  });

  describe('A7 · passo 1 (households), current_database() e releitura', () => {
    beforeAll(resetCentral);

    it('rejeita quando a conexão da Família aponta para o próprio banco central', async () => {
      await expect(registerHousehold(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), OPTS)).rejects.toThrow(
        'apontou para o banco central',
      );
      expect(await centralCounts()).toEqual(EMPTY);
    });

    it('rejeita sem sobrescrever se a Família 1 já existir com status diferente de active ou outro db_name', async () => {
      await central`
        INSERT INTO households (id, db_name, status)
        VALUES (${FOUNDING_HOUSEHOLD_ID}, ${FAMILY}, 'blocked')`;
      try {
        await expect(registerHousehold(PROV_URL(), OPTS)).rejects.toThrow('db_name ou status');
        const [row] = await central<{ status: string }[]>`
          SELECT status FROM households WHERE id = ${FOUNDING_HOUSEHOLD_ID}`;
        expect(row?.status).toBe('blocked');
      } finally {
        await resetCentral();
      }

      await central`
        INSERT INTO households (id, db_name, status)
        VALUES (${FOUNDING_HOUSEHOLD_ID}, 'outro_banco', 'active')`;
      try {
        await expect(registerHousehold(PROV_URL(), OPTS)).rejects.toThrow('db_name ou status');
        const [row] = await central<{ db_name: string }[]>`
          SELECT db_name FROM households WHERE id = ${FOUNDING_HOUSEHOLD_ID}`;
        expect(row?.db_name).toBe('outro_banco');
      } finally {
        await resetCentral();
      }
    });
  });

  describe('A3 e A7 · recusas no passo 2 sem gravar nada em accounts/memberships', () => {
    beforeAll(async () => {
      await resetCentral();
      await resetUsers();
      await registerHousehold(PROV_URL(), OPTS);
    });

    it('e-mail repetido ignorando maiúsculas (A@x e a@x): aborta a transação inteira', async () => {
      await family`DELETE FROM users WHERE id = ${BIA}`;
      await family`
        INSERT INTO users (id, name, email, password_hash, created_at)
        VALUES (${CAIO}, 'Ana Duplicada', 'ANA@exemplo.test', 'hash-ficticio-caio', '2026-01-10 00:00:00+00')`;
      try {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('E-mail repetido em users');
        expect(await centralCounts()).toEqual({ households: 1, accounts: 0, memberships: 0, meta: 0 });
      } finally {
        await resetUsers();
      }
    });

    it('mesmo e-mail com outro id já no central: aborta sem gravar nenhuma conta', async () => {
      await central`
        INSERT INTO accounts (id, email, name, password_hash)
        VALUES (${CAIO}, 'bia@exemplo.test', 'Outra Pessoa', 'hash-ficticio-outra')`;
      try {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('já usados por outra conta');
        expect(await centralCounts()).toEqual({ households: 1, accounts: 1, memberships: 0, meta: 0 });
      } finally {
        await central`DELETE FROM accounts WHERE id = ${CAIO}`;
      }
    });

    it('0 usuários ou mais de 2 usuários: aborta sem gravar nada', async () => {
      await family`DELETE FROM users`;
      try {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('encontrado: 0');
        expect(await centralCounts()).toEqual({ households: 1, accounts: 0, memberships: 0, meta: 0 });
      } finally {
        await resetUsers();
      }

      await family`
        INSERT INTO users (id, name, email, password_hash, created_at)
        VALUES (${CAIO}, 'Caio Extra', 'caio@exemplo.test', 'hash-ficticio-caio', '2026-03-01 00:00:00+00')`;
      try {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('encontrado: 3');
        expect(await centralCounts()).toEqual({ households: 1, accounts: 0, memberships: 0, meta: 0 });
      } finally {
        await resetUsers();
      }
    });

    it('created_at empatado: aborta sem desempatar por id', async () => {
      const same = '2026-01-20 12:00:00.000000+00';
      await family`UPDATE users SET created_at = ${same}`;
      try {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('created_at');
        expect(await centralCounts()).toEqual({ households: 1, accounts: 0, memberships: 0, meta: 0 });
      } finally {
        await resetUsers();
      }
    });
  });

  describe('cópia completa, idempotência (A2), 2FA (A5), --conferir e marca (A1)', () => {
    beforeAll(async () => {
      await resetCentral();
      await resetUsers();
    });

    it('--conferir antes da cópia devolve DIFERENTE com accounts=0', async () => {
      expect(await verifyBackfill(APP_URL(), OPTS)).toEqual({
        equal: false,
        users: 2,
        accounts: 0,
        memberships: 0,
        roles: [],
      });
    });

    it('1ª execução: copia contas com mesmo id, registra Família 1, vínculos corretos, 2FA funciona sem AUTH_SECRET e users intocado', async () => {
      const prevAuthSecret = process.env.AUTH_SECRET;
      delete process.env.AUTH_SECRET;
      const beforeUsers = await usersSnapshot();
      try {
        const result = await backfillCentral({ provisionerUrl: PROV_URL(), appUrl: APP_URL() }, OPTS);
        expect(result).toEqual({
          household: { householdId: FOUNDING_HOUSEHOLD_ID, dbName: FAMILY, created: true },
          accounts: {
            users: 2,
            accounts: 2,
            memberships: 2,
            accountsCreated: 2,
            membershipsCreated: 2,
            equal: true,
          },
        });
      } finally {
        if (prevAuthSecret !== undefined) process.env.AUTH_SECRET = prevAuthSecret;
      }

      expect(await centralCounts()).toEqual({ households: 1, accounts: 2, memberships: 2, meta: 0 });
      expect(await loginRows(central, 'accounts')).toEqual(await loginRows(family, 'users'));

      // A7: db_name real da Família, status active, exatamente 1 titular (mais antigo) e 1 cônjuge.
      const [hh] = await central<{ id: string; db_name: string; status: string }[]>`
        SELECT id, db_name, status FROM households`;
      expect(hh).toEqual({ id: FOUNDING_HOUSEHOLD_ID, db_name: FAMILY, status: 'active' });

      const members = await central<
        { account_id: string; household_id: string; role: string; joined_at: string }[]
      >`
        SELECT account_id, household_id, role,
               to_char(joined_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS joined_at
          FROM memberships ORDER BY joined_at ASC`;
      expect(members).toEqual([
        {
          account_id: BIA,
          household_id: FOUNDING_HOUSEHOLD_ID,
          role: 'titular',
          joined_at: '2026-01-15 09:30:00.000001',
        },
        {
          account_id: ANA,
          household_id: FOUNDING_HOUSEHOLD_ID,
          role: 'conjuge',
          joined_at: '2026-02-01 10:00:00.654321',
        },
      ]);

      // A5: 2FA copiado cifrado byte a byte; mesmo código TOTP funciona lendo `accounts.totp_secret` no central.
      const [accAna] = await central<{ totp_secret: string; totp_last_step: number }[]>`
        SELECT totp_secret, totp_last_step FROM accounts WHERE id = ${ANA}`;
      expect(accAna?.totp_secret).toBe(ANA_TOTP_SEALED);
      const decrypted = openSecret(accAna!.totp_secret, deriveKey(FAKE_AUTH_SECRET));
      expect(decrypted).toBe(ANA_TOTP_PLAIN);
      const nowMs = (Number(accAna!.totp_last_step) + 10) * 30_000;
      const code = totpCode(ANA_TOTP_PLAIN, totpStep(nowMs));
      expect(verifyTotp(decrypted!, code, nowMs, Number(accAna!.totp_last_step))).toBe(totpStep(nowMs));

      // Fase A: `users` não foi alterado em nenhuma coluna.
      expect(await usersSnapshot()).toEqual(beforeUsers);

      // `--conferir`: IGUAL, com papéis apenas com primeiro nome (sem sobrenome).
      expect(await verifyBackfill(APP_URL(), OPTS)).toEqual({
        equal: true,
        users: 2,
        accounts: 2,
        memberships: 2,
        roles: [
          { firstName: 'Bia', role: 'titular' },
          { firstName: 'Ana', role: 'conjuge' },
        ],
      });
    });

    it('A2 · 2ª execução (sem marca): idempotente e nunca sobrescreve senha, 2FA nem session_version trocados no central', async () => {
      // Repetição limpa: 0 novas linhas, IGUAL.
      expect(await backfillCentral({ provisionerUrl: PROV_URL(), appUrl: APP_URL() }, OPTS)).toEqual({
        household: { householdId: FOUNDING_HOUSEHOLD_ID, dbName: FAMILY, created: false },
        accounts: {
          users: 2,
          accounts: 2,
          memberships: 2,
          accountsCreated: 0,
          membershipsCreated: 0,
          equal: true,
        },
      });

      // Troca de senha, 2FA e session_version no central: nova execução preserva o central e `--conferir` dá DIFERENTE.
      await central`
        UPDATE accounts
           SET password_hash = 'hash-trocado-no-central',
               totp_last_step = 59000099,
               session_version = 9
         WHERE id = ${ANA}`;
      try {
        const rerun = await copyAccounts(APP_URL(), OPTS);
        expect(rerun).toEqual({
          users: 2,
          accounts: 2,
          memberships: 2,
          accountsCreated: 0,
          membershipsCreated: 0,
          equal: false,
        });
        const [a] = await central<
          { password_hash: string; totp_last_step: number; session_version: number }[]
        >`
          SELECT password_hash, totp_last_step::int, session_version FROM accounts WHERE id = ${ANA}`;
        expect(a).toEqual({
          password_hash: 'hash-trocado-no-central',
          totp_last_step: 59000099,
          session_version: 9,
        });
        expect((await verifyBackfill(APP_URL(), OPTS)).equal).toBe(false);
      } finally {
        await central`
          UPDATE accounts
             SET password_hash = 'hash-ficticio-ana',
                 totp_last_step = 59000001,
                 session_version = 3
           WHERE id = ${ANA}`;
      }
      expect((await verifyBackfill(APP_URL(), OPTS)).equal).toBe(true);
    });

    it('A1 · com a marca backfill_closed: recusa antes de tudo e não recria conta apagada', async () => {
      await central`DELETE FROM accounts WHERE id = ${ANA}`;
      await central`INSERT INTO central_meta (key) VALUES (${BACKFILL_CLOSED_KEY})`;
      const before = await centralCounts();
      expect(before).toEqual({ households: 1, accounts: 1, memberships: 1, meta: 1 });
      try {
        await expect(registerHousehold(PROV_URL(), OPTS)).rejects.toThrow('backfill_closed');
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('backfill_closed');
        await expect(
          backfillCentral({ provisionerUrl: PROV_URL(), appUrl: APP_URL() }, OPTS),
        ).rejects.toThrow('backfill_closed');
        expect(await centralCounts()).toEqual(before);
      } finally {
        await central`DELETE FROM central_meta WHERE key = ${BACKFILL_CLOSED_KEY}`;
      }
      // Sem a marca, a repetição recoloca Ana sem mexer em Bia.
      expect(await copyAccounts(APP_URL(), OPTS)).toMatchObject({
        accountsCreated: 1,
        membershipsCreated: 1,
        equal: true,
      });
    });

    it('1 usuário sozinho (e e-mail com maiúscula única): titular único, normalizado em minúsculas, --conferir IGUAL', async () => {
      await resetCentral();
      await family`DELETE FROM users WHERE id = ${ANA}`;
      await family`UPDATE users SET email = 'Bia@Exemplo.Test' WHERE id = ${BIA}`;
      try {
        const res = await backfillCentral({ provisionerUrl: PROV_URL(), appUrl: APP_URL() }, OPTS);
        expect(res.accounts).toEqual({
          users: 1,
          accounts: 1,
          memberships: 1,
          accountsCreated: 1,
          membershipsCreated: 1,
          equal: true,
        });
        const [acc] = await central<{ email: string }[]>`SELECT email FROM accounts WHERE id = ${BIA}`;
        expect(acc?.email).toBe('bia@exemplo.test');
        expect(await verifyBackfill(APP_URL(), OPTS)).toEqual({
          equal: true,
          users: 1,
          accounts: 1,
          memberships: 1,
          roles: [{ firstName: 'Bia', role: 'titular' }],
        });
      } finally {
        await resetUsers();
        await resetCentral();
      }
    });
  });

  describe('titular informado com --titular (EDU-148)', () => {
    const DUDA = 'duda@exemplo.test';
    const ENZO = 'enzo@exemplo.test';
    const NOBODY = 'ninguem@exemplo.test';
    const ONLY_HOUSEHOLD = { households: 1, accounts: 0, memberships: 0, meta: 0 };

    const as = (titularEmail: string) => ({ ...OPTS, titularEmail });

    /** Dois usuários criados pelo seed de verdade: a mesma transação dá a mesma `created_at` aos dois. */
    const seedTie = async () => {
      await family`DELETE FROM users`;
      await seed(
        drizzle(family),
        seedConfigFromEnv({
          SEED_USER1_NAME: 'Duda Sobrenome',
          SEED_USER1_EMAIL: DUDA,
          SEED_USER1_PASSWORD: randomBytes(12).toString('hex'),
          SEED_USER2_NAME: 'Enzo Sobrenome',
          SEED_USER2_EMAIL: ENZO,
          SEED_USER2_PASSWORD: randomBytes(12).toString('hex'),
          SEED_OPENING_BALANCE: '0,00',
          SEED_OPENING_BALANCE_DATE: '2026-01-01',
        }),
      );
      const [row] = await family<{ total: number; dates: number }[]>`
        SELECT count(*)::int AS total, count(DISTINCT created_at)::int AS dates FROM users`;
      expect(row).toEqual({ total: 2, dates: 1 });
    };

    const rolesByEmail = async () =>
      Object.fromEntries(
        (
          await central<{ email: string; role: string }[]>`
            SELECT a.email, m.role FROM memberships m JOIN accounts a ON a.id = m.account_id`
        ).map((r) => [r.email, r.role]),
      );

    const centralSnapshot = async () =>
      (
        await central<{ r: string }[]>`
          SELECT row_to_json(a)::text AS r FROM accounts a
          UNION ALL SELECT row_to_json(m)::text FROM memberships m
          UNION ALL SELECT row_to_json(h)::text FROM households h
          ORDER BY r`
      ).map((x) => x.r);

    /** Saída completa da linha de comando, com o central de teste. */
    const cli = async (args: string[], url: string | undefined = APP_URL()) => {
      const lines: string[] = [];
      const push = (line: string) => void lines.push(line);
      const code = await runBackfillCli(args, url, OPTS, { log: push, error: push });
      return { code, out: lines.join('\n') };
    };

    beforeEach(async () => {
      await resetCentral();
      await registerHousehold(PROV_URL(), OPTS);
    });

    afterAll(async () => {
      await resetUsers();
      await resetCentral();
    });

    describe('com empate criado pelo seed', () => {
      beforeEach(seedTie);

      it('sem --titular: a cópia recusa sem gravar e o --conferir dá DIFERENTE e diz o que falta', async () => {
        await expect(copyAccounts(APP_URL(), OPTS)).rejects.toThrow('--titular');
        expect(await centralCounts()).toEqual(ONLY_HOUSEHOLD);

        expect(await verifyBackfill(APP_URL(), OPTS)).toMatchObject({ equal: false, titularMissing: true });
        const r = await cli(['--conferir']);
        expect(r.code).toBe(1);
        expect(r.out).toContain('DIFERENTE');
        expect(r.out).toContain('falta --titular');

        // Também depois de uma cópia correta: sem o titular informado, os papéis não têm com o que ser conferidos.
        await copyAccounts(APP_URL(), as(DUDA));
        const after = await cli(['--conferir']);
        expect(after.code).toBe(1);
        expect(after.out).toContain('DIFERENTE');
        expect(after.out).toContain('falta --titular');
      });

      it.each([
        ['o primeiro', DUDA, 'Duda', ENZO, 'Enzo'],
        ['o segundo', ENZO, 'Enzo', DUDA, 'Duda'],
      ])(
        'com --titular sendo %s usuário do seed: copia, e o --conferir confere contra ele',
        async (_n, titular, titularName, other, otherName) => {
          const beforeUsers = await usersSnapshot();
          expect(await copyAccounts(APP_URL(), as(titular))).toEqual({
            users: 2,
            accounts: 2,
            memberships: 2,
            accountsCreated: 2,
            membershipsCreated: 2,
            equal: true,
          });
          expect(await rolesByEmail()).toEqual({ [titular]: 'titular', [other]: 'conjuge' });
          expect(await loginRows(central, 'accounts')).toEqual(await loginRows(family, 'users'));
          expect(await usersSnapshot()).toEqual(beforeUsers);

          const ok = await cli(['--conferir', '--titular', titular]);
          expect(ok.code).toBe(0);
          expect(ok.out).toContain('[backfill] IGUAL');
          expect(ok.out).toContain(`${titularName} = titular`);
          expect(ok.out).toContain(`${otherName} = conjuge`);

          const swapped = await cli(['--conferir', '--titular', other]);
          expect(swapped.code).toBe(1);
          expect(swapped.out).toContain('DIFERENTE');
          expect(swapped.out).not.toContain('falta --titular');
        },
      );

      it('maiúsculas no --titular e em users não fazem diferença', async () => {
        await family`UPDATE users SET email = 'Enzo@Exemplo.Test' WHERE email = ${ENZO}`;
        expect(await copyAccounts(APP_URL(), as('ENZO@exemplo.TEST'))).toMatchObject({ equal: true });
        expect(await rolesByEmail()).toEqual({ [ENZO]: 'titular', [DUDA]: 'conjuge' });
        expect(await verifyBackfill(APP_URL(), as('eNZO@EXEMPLO.test'))).toMatchObject({ equal: true });
      });

      it('2ª execução igual não grava nada novo; com o titular trocado recusa e nada muda', async () => {
        await copyAccounts(APP_URL(), as(DUDA));
        const before = await centralSnapshot();

        expect(await copyAccounts(APP_URL(), as(DUDA))).toMatchObject({
          accountsCreated: 0,
          membershipsCreated: 0,
          equal: true,
        });
        expect(await centralSnapshot()).toEqual(before);

        await expect(copyAccounts(APP_URL(), as(ENZO))).rejects.toThrow('Vínculos inconsistentes');
        expect(await centralSnapshot()).toEqual(before);
        expect(await verifyBackfill(APP_URL(), as(DUDA))).toMatchObject({ equal: true });
      });
    });

    describe('sem empate', () => {
      beforeEach(resetUsers);

      it('e-mail do usuário mais antigo: copia e confere como sem o argumento', async () => {
        expect(await copyAccounts(APP_URL(), as('BIA@exemplo.test'))).toMatchObject({ equal: true });
        expect(await rolesByEmail()).toEqual({
          'bia@exemplo.test': 'titular',
          'ana@exemplo.test': 'conjuge',
        });
        const informed = await verifyBackfill(APP_URL(), as('bia@exemplo.test'));
        expect(informed).toMatchObject({ equal: true });
        expect(informed).toEqual(await verifyBackfill(APP_URL(), OPTS));
      });

      it('e-mail de outro usuário: cópia e --conferir recusam e nada é gravado', async () => {
        await expect(copyAccounts(APP_URL(), as('ana@exemplo.test'))).rejects.toThrow('mais antigo');
        await expect(verifyBackfill(APP_URL(), as('ana@exemplo.test'))).rejects.toThrow('mais antigo');
        expect(await centralCounts()).toEqual(ONLY_HOUSEHOLD);

        // Mesmo com a cópia já certa, o --conferir não aceita o titular errado.
        await copyAccounts(APP_URL(), OPTS);
        await expect(verifyBackfill(APP_URL(), as('ana@exemplo.test'))).rejects.toThrow('mais antigo');
      });
    });

    it.each([
      ['com empate', seedTie],
      ['sem empate', resetUsers],
    ])('%s: --titular inexistente ou vazio é recusado nos dois comandos, sem gravar', async (_n, prepare) => {
      await prepare();
      for (const [email, message] of [
        [NOBODY, 'não é de nenhum usuário'],
        ['', 'vazio'],
        ['   ', 'vazio'],
      ] as const) {
        await expect(copyAccounts(APP_URL(), as(email))).rejects.toThrow(message);
        await expect(verifyBackfill(APP_URL(), as(email))).rejects.toThrow(message);
      }
      expect(await centralCounts()).toEqual(ONLY_HOUSEHOLD);
    });

    it('conta que não está ativa no central: a cópia também diz DIFERENTE e sai com 1, como o --conferir', async () => {
      await resetUsers();
      await copyAccounts(APP_URL(), OPTS);
      for (const status of ['blocked', 'leaving']) {
        await central`UPDATE accounts SET status = ${status} WHERE id = ${ANA}`;
        expect(await copyAccounts(APP_URL(), OPTS)).toMatchObject({ accountsCreated: 0, equal: false });
        expect(await verifyBackfill(APP_URL(), OPTS)).toMatchObject({ equal: false });
        for (const mode of ['accounts', '--conferir']) {
          const r = await cli([mode]);
          expect(r.out).toContain('DIFERENTE (');
          expect(r.code, r.out).toBe(1);
        }
      }
      await central`UPDATE accounts SET status = 'active' WHERE id = ${ANA}`;
      expect(await copyAccounts(APP_URL(), OPTS)).toMatchObject({ equal: true });
      for (const mode of ['accounts', '--conferir']) {
        const r = await cli([mode]);
        expect(r.out).toContain('IGUAL (');
        expect(r.code, r.out).toBe(0);
      }
    });

    it('nenhuma saída da linha de comando repete o e-mail, nem a de uso errado', async () => {
      await seedTie();
      const outputs: { code: number; out: string }[] = [];
      const run = async (expected: number, args: string[], url?: string) => {
        const r = await cli(args, url);
        expect(r.code, `${args[0]}: ${r.out}`).toBe(expected);
        outputs.push(r);
      };

      // Uso errado: 64, sem abrir conexão.
      await run(64, ['household', '--titular', DUDA]);
      await run(64, ['accounts', DUDA]);
      await run(64, ['accounts', `--titular=${DUDA}`]);
      await run(64, ['accounts', '--titular']);
      await run(64, ['accounts', '--titular', '']);
      await run(64, ['accounts', '--titular', '--conferir']);
      await run(64, ['accounts', '--titular', DUDA, ENZO]);
      await run(64, ['--conferir', '--titular', DUDA, '--titular', ENZO]);
      await run(64, ['--titular', DUDA]);
      expect(await centralCounts()).toEqual(ONLY_HOUSEHOLD);

      // Recusas da regra.
      await run(1, ['accounts']);
      await run(1, ['accounts', '--titular', NOBODY]);
      await run(1, ['--conferir', '--titular', NOBODY]);
      // Falha de conexão e de papel.
      await run(1, ['accounts', '--titular', DUDA], urlFor(FAMILY, ROLES.app, 'senha-errada'));
      await run(1, ['accounts', '--titular', DUDA], PROV_URL());
      // Sucesso e titular trocado.
      await run(0, ['accounts', '--titular', DUDA]);
      await run(0, ['--conferir', '--titular', DUDA]);
      await run(1, ['--conferir', '--titular', ENZO]);
      await run(1, ['accounts', '--titular', ENZO]);
      await resetUsers();
      await run(1, ['accounts', '--titular', 'ana@exemplo.test']);
      await run(1, ['--conferir', '--titular', 'ana@exemplo.test']);

      const all = outputs.map((o) => o.out).join('\n');
      expect(all).not.toMatch(/exemplo\.test/i);
      expect(all).not.toContain('Sobrenome');
      for (const secret of [APP_PASS, PROV_PASS]) expect(all).not.toContain(secret);
    });
  });

  describe('A4 e A5 · log sem valores sensíveis e bundle dist/backfill-central.mjs', () => {
    it('erro do Postgres sai só com código e tabela (sem detail nem e-mail); código não toca AUTH_SECRET', async () => {
      const src = readFileSync('src/db/backfill-central.ts', 'utf8');
      expect(src).not.toMatch(/from\s+['"][^'"]*secret-box/);
      expect(src).not.toContain('process.env.AUTH_SECRET');

      await central`
        INSERT INTO accounts (id, email, name, password_hash)
        VALUES (${BIA}, 'bia@exemplo.test', 'Bia', 'hash-ficticio-bia')
        ON CONFLICT (id) DO NOTHING`;
      const err = await central`
        INSERT INTO accounts (id, email, name, password_hash)
        VALUES (${CAIO}, 'bia@exemplo.test', 'Outra Pessoa', 'hash-ficticio-outra')`.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(postgres.PostgresError);
      expect((err as postgres.PostgresError).detail).toContain('bia@exemplo.test');
      expect(describeBackfillError(err)).toBe('erro do Postgres 23505 na tabela accounts.');
      expect(describeBackfillError(new Error(`falha em ${PROV_PASS}`), [PROV_PASS])).not.toContain(PROV_PASS);
    });

    it('dist/backfill-central.mjs: rejeita subcomando inválido, nunca roda roles/central e não vaza segredos nem sobrenomes', () => {
      expect(existsSync('dist/backfill-central.mjs'), 'rode pnpm build:scripts antes').toBe(true);
      const cli = (args: string[], env: Record<string, string>) =>
        spawnSync(process.execPath, ['dist/backfill-central.mjs', ...args], {
          env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', ...env },
          encoding: 'utf8',
        });

      const bad = cli(['invalido'], { DATABASE_URL: APP_URL() });
      expect(bad.status).toBe(64);
      expect(bad.stderr).toContain('[backfill] uso:');
      expect(bad.stdout + bad.stderr).not.toContain('[roles]');
      expect(bad.stdout + bad.stderr).not.toContain('[central]');

      // Uso errado do `--titular` no bundle: 64, sem repetir o e-mail recebido (EDU-148).
      const misuse = cli(['household', '--titular', 'bia@exemplo.test'], { DATABASE_URL: PROV_URL() });
      expect(misuse.status).toBe(64);
      expect(misuse.stdout + misuse.stderr).not.toContain('bia@exemplo.test');

      // O CLI usa `finah_central` (que não existe neste Postgres de teste): erro do Postgres sanitizado.
      const failed = cli(['household'], { DATABASE_URL: PROV_URL() });
      expect(failed.status).toBe(1);
      const out = failed.stdout + failed.stderr;
      expect(out).toMatch(/^\[backfill\] falhou: erro do Postgres \w+\.\n$/);
      for (const secret of [
        'bia@exemplo.test',
        'ana@exemplo.test',
        'Sobrenome',
        'hash-ficticio',
        ANA_TOTP_PLAIN,
        ANA_TOTP_SEALED,
        PROV_PASS,
        APP_PASS,
      ]) {
        expect(out).not.toContain(secret);
      }
    });
  });
});
