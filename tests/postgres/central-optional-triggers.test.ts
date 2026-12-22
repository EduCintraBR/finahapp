/**
 * Provas em Postgres real dos gatilhos do convite e da nova tentativa no central (EDU-104): a conferência exige os
 * dois, recusa qualquer diferença, e o SQL guardado em `fixtures/` segue as regras de cada papel.
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CENTRAL_ALLOWED_TRIGGERS } from '@/db/catalog-audit';
import { applyCentralGrants, SYSTEM_DATABASES } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_copt_central_test';
const FAMILY = 'finah_copt_family_test';
const TEST_DBS = [CENTRAL, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const UNKNOWN_ROLE = 'finah_copt_unknown_test';
const TRIGGERS_SQL = readFileSync(
  new URL('./fixtures/central-optional-triggers.sql', import.meta.url),
  'utf8',
);

/** Estrutura que os gatilhos usam e que só nasce na migração deles. `IF NOT EXISTS`: continua valendo depois dela. */
const NEXT_STRUCTURE = `
  ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "used_by_account_id" uuid REFERENCES "accounts"("id") ON DELETE SET NULL;
  ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "signup_deleted_at" timestamptz;
  CREATE TABLE IF NOT EXISTS "provision_retries" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "household_id" uuid NOT NULL REFERENCES "households"("id"),
    "requested_by_account_id" uuid REFERENCES "accounts"("id") ON DELETE SET NULL,
    "requested_by_admin_id" uuid REFERENCES "admin_users"("id"),
    "created_at" timestamptz NOT NULL DEFAULT clock_timestamp()
  );`;

const HOUSEHOLD = '00000000-0000-4000-8000-000000000001';
const OTHER_HOUSEHOLD = '00000000-0000-4000-8000-000000000002';
const ACCOUNT = '00000000-0000-4000-8000-000000000011';
const LEFT_ACCOUNT = '00000000-0000-4000-8000-000000000012';
const ADMIN_USER = '00000000-0000-4000-8000-000000000021';

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

describe('gatilhos do convite e da nova tentativa no banco central (EDU-104)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let systemDbsToRestore: string[] = [];

  async function asProvisioner(statement: string): Promise<void> {
    await central.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "finah_provisioner"`);
      await tx.unsafe(statement);
    });
  }

  const dropTriggers = () =>
    central.unsafe(
      `DROP FUNCTION IF EXISTS "public"."invites_update_guard"(), "public"."provision_retries_guard"() CASCADE`,
    );

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    // O passo `prepare` tira o CONNECT de PUBLIC dos bancos do sistema: o afterAll devolve, para não mexer no cluster.
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);

    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
    const family = postgres(urlFor(FAMILY), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(family, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await family.end();
    }
    await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
    await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), { dbName: CENTRAL });

    central = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    await asProvisioner(NEXT_STRUCTURE);
    await central.unsafe(`
      INSERT INTO "households" ("id") VALUES ('${HOUSEHOLD}'), ('${OTHER_HOUSEHOLD}');
      INSERT INTO "accounts" ("id", "email", "name", "password_hash") VALUES
        ('${ACCOUNT}', 'ativa@example.com', 'Pessoa Ativa', 'x'),
        ('${LEFT_ACCOUNT}', 'saiu@example.com', 'Pessoa Saiu', 'x');
      INSERT INTO "memberships" ("account_id", "household_id", "role", "left_at") VALUES
        ('${ACCOUNT}', '${HOUSEHOLD}', 'titular', NULL),
        ('${LEFT_ACCOUNT}', '${HOUSEHOLD}', 'conjuge', now());
      INSERT INTO "admin_users" ("id", "email", "password_hash") VALUES ('${ADMIN_USER}', 'painel@example.com', 'x');
    `);
  });

  beforeEach(async () => {
    await dropTriggers();
    await asProvisioner(TRIGGERS_SQL);
  });

  afterAll(async () => {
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

  it('o passo `grants` do deploy exige os dois gatilhos', async () => {
    const grants = () => runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    const missing = 'Gatilhos esperados ausentes';
    await expect(grants()).resolves.not.toThrow();
    await central.unsafe(`DROP TRIGGER "provision_retries_guard" ON "provision_retries"`);
    await expect(grants()).rejects.toThrow(`${missing}: public.provision_retries.provision_retries_guard.`);
    await dropTriggers();
    await expect(grants()).rejects.toThrow(`${missing}: public.invites.invites_update_guard`);
  });

  it('gatilho com qualquer diferença é recusado', async () => {
    const changed = 'Gatilhos diferentes do esperado';
    const unexpected = 'Gatilhos fora da lista permitida';
    for (const [name, table, event] of [
      ['invites_update_guard', 'invites', 'UPDATE'],
      ['provision_retries_guard', 'provision_retries', 'INSERT'],
    ] as const) {
      const recreate = (clause: string) =>
        `DROP TRIGGER "${name}" ON "${table}"; CREATE TRIGGER "${name}" ${clause} EXECUTE FUNCTION "public"."${name}"()`;
      for (const [statement, expectedError] of [
        [
          `CREATE OR REPLACE FUNCTION "public"."${name}"() RETURNS trigger LANGUAGE plpgsql
             SET search_path = pg_catalog, pg_temp AS 'BEGIN RETURN NEW; END'`,
          changed,
        ],
        [`ALTER FUNCTION "public"."${name}"() RESET search_path`, changed],
        [`ALTER TABLE "${table}" DISABLE TRIGGER "${name}"`, changed],
        [`ALTER TABLE "${table}" ENABLE REPLICA TRIGGER "${name}"`, changed],
        [recreate(`AFTER ${event} ON "${table}" FOR EACH ROW`), changed],
        [recreate(`BEFORE ${event} ON "${table}" FOR EACH ROW WHEN (NEW.id IS NULL)`), changed],
        [recreate(`BEFORE ${event} ON "households" FOR EACH ROW`), unexpected],
      ] as const) {
        await dropTriggers();
        await asProvisioner(TRIGGERS_SQL);
        await central.unsafe(statement);
        await expect(applyCentralGrants(central), statement).rejects.toThrow(expectedError);
      }
    }
  });

  it('o SQL guardado cria exatamente os gatilhos fixados na conferência, com a forma combinada das funções', async () => {
    const ids = ['public.invites.invites_update_guard', 'public.provision_retries.provision_retries_guard'];
    const rows = await central<
      { id: string; fn: string; tgtype: number; bodySha256: string; definer: boolean; config: string[] }[]
    >`
      SELECT 'public.' || c.relname || '.' || t.tgname AS id,
             'public.' || p.proname || '()' AS fn,
             t.tgtype::int AS tgtype,
             encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS "bodySha256",
             p.prosecdef AS definer,
             p.proconfig AS config
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE p.proname IN ('invites_update_guard', 'provision_retries_guard')
       ORDER BY 1
    `;
    expect(rows.map((r) => ({ ...r }))).toEqual(
      ids.map((id) => ({
        id,
        ...CENTRAL_ALLOWED_TRIGGERS.get(id),
        definer: false,
      })),
    );
  });

  describe('regras por papel', () => {
    /**
     * Roda `statement` como `role`, com permissão de tabela de sobra para que só o gatilho possa recusar, e desfaz tudo.
     * `setup` roda antes, como superusuário. Devolve o código do erro, ou o número de linhas mudadas.
     */
    async function runAs(role: string, setup: string, statement: string): Promise<string | number> {
      const undo = new Error('rollback');
      let result: string | number = 'não rodou';
      await central
        .begin(async (tx) => {
          if (role === UNKNOWN_ROLE) await tx.unsafe(`CREATE ROLE "${UNKNOWN_ROLE}"`);
          await tx.unsafe(`GRANT USAGE ON SCHEMA "public" TO "${role}"`);
          await tx.unsafe(`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA "public" TO "${role}"`);
          await tx.unsafe(setup);
          await tx.unsafe(`SET LOCAL ROLE "${role}"`);
          result = await tx.unsafe(statement).then(
            (r) => r.count,
            (err: { code?: string }) => err.code ?? String(err),
          );
          throw undo;
        })
        .catch((err: unknown) => {
          if (err !== undo) throw err;
        });
      return result;
    }

    const REFUSED = '42501';

    /** Um convite, com as colunas que mudam em cada caso. */
    function invite(kind: 'titular' | 'conjuge', set: Record<string, string> = {}): string {
      const values: Record<string, string> = {
        token_hash: `'x'`,
        kind: `'${kind}'`,
        household_id: kind === 'conjuge' ? `'${HOUSEHOLD}'` : 'NULL',
        expires_at: `now() + interval '1 day'`,
        ...set,
      };
      return `INSERT INTO "invites" (${Object.keys(values).join(', ')}) VALUES (${Object.values(values).join(', ')})`;
    }
    const update = (set: string) => `UPDATE "invites" SET ${set}`;

    const USE_TITULAR = `used_at = now(), used_by_account_id = '${ACCOUNT}'`;
    const EXPIRED = { expires_at: `now() - interval '1 second'` };
    const REVOKED = { revoked_at: 'now()' };
    const USED = { used_at: 'now()' };
    const USED_BY = { ...USED, used_by_account_id: `'${ACCOUNT}'` };

    it.each<[string, string, string, string, string | number]>([
      // App, convite de titular
      ['app usa o de titular com a conta', ROLES.app, invite('titular'), USE_TITULAR, 1],
      ['sem a conta', ROLES.app, invite('titular'), 'used_at = now()', REFUSED],
      ['só a conta', ROLES.app, invite('titular'), `used_by_account_id = '${ACCOUNT}'`, REFUSED],
      [
        'outra hora',
        ROLES.app,
        invite('titular'),
        `${USE_TITULAR.replace('now()', `now() - interval '1 hour'`)}`,
        REFUSED,
      ],
      ['vencido', ROLES.app, invite('titular', EXPIRED), USE_TITULAR, REFUSED],
      ['revogado', ROLES.app, invite('titular', REVOKED), USE_TITULAR, REFUSED],
      ['já usado', ROLES.app, invite('titular', USED), USE_TITULAR, REFUSED],
      [
        'já com outra conta',
        ROLES.app,
        invite('titular', { used_by_account_id: `'${LEFT_ACCOUNT}'` }),
        USE_TITULAR,
        REFUSED,
      ],
      [
        'troca a conta',
        ROLES.app,
        invite('titular', USED_BY),
        `used_by_account_id = '${LEFT_ACCOUNT}'`,
        REFUSED,
      ],
      [
        'desfaz o uso',
        ROLES.app,
        invite('titular', USED_BY),
        'used_at = NULL, used_by_account_id = NULL',
        REFUSED,
      ],
      ['app revoga o de titular', ROLES.app, invite('titular'), 'revoked_at = now()', REFUSED],
      ['app usa e revoga junto', ROLES.app, invite('titular'), `${USE_TITULAR}, revoked_at = now()`, REFUSED],
      // App, convite de cônjuge
      ['app usa o de cônjuge', ROLES.app, invite('conjuge'), 'used_at = now()', 1],
      ['com conta', ROLES.app, invite('conjuge'), USE_TITULAR, REFUSED],
      ['vencido', ROLES.app, invite('conjuge', EXPIRED), 'used_at = now()', REFUSED],
      ['revogado', ROLES.app, invite('conjuge', REVOKED), 'used_at = now()', REFUSED],
      ['desfaz o uso', ROLES.app, invite('conjuge', USED), 'used_at = NULL', REFUSED],
      ['app revoga o de cônjuge', ROLES.app, invite('conjuge'), 'revoked_at = now()', 1],
      ['revoga o usado', ROLES.app, invite('conjuge', USED), 'revoked_at = now()', REFUSED],
      ['desfaz a revogação', ROLES.app, invite('conjuge', REVOKED), 'revoked_at = NULL', REFUSED],
      ['usa e revoga junto', ROLES.app, invite('conjuge'), 'used_at = now(), revoked_at = now()', REFUSED],
      // Painel
      ['painel revoga o de titular', ROLES.admin, invite('titular'), 'revoked_at = now()', 1],
      ['painel revoga o vencido', ROLES.admin, invite('titular', EXPIRED), 'revoked_at = now()', 1],
      ['painel revoga o usado', ROLES.admin, invite('titular', USED_BY), 'revoked_at = now()', REFUSED],
      ['painel desfaz a revogação', ROLES.admin, invite('titular', REVOKED), 'revoked_at = NULL', REFUSED],
      ['painel revoga o de cônjuge', ROLES.admin, invite('conjuge'), 'revoked_at = now()', REFUSED],
      ['painel usa o de titular', ROLES.admin, invite('titular'), USE_TITULAR, REFUSED],
      ['painel usa o de cônjuge', ROLES.admin, invite('conjuge'), 'used_at = now()', REFUSED],
      // Marca da limpeza e demais papéis
      ['app põe a marca', ROLES.app, invite('titular', USED_BY), 'signup_deleted_at = now()', REFUSED],
      ['painel põe a marca', ROLES.admin, invite('titular', USED_BY), 'signup_deleted_at = now()', REFUSED],
      [
        'provisioner põe a marca',
        ROLES.provisioner,
        invite('titular', USED_BY),
        'signup_deleted_at = now()',
        1,
      ],
      ['papel desconhecido, sem mudar nada', UNKNOWN_ROLE, invite('conjuge'), 'used_at = used_at', REFUSED],
    ])('convite: %s (%s)', async (_name, role, setup, set, expected) => {
      expect(await runAs(role, setup, update(set))).toBe(expected);
    });

    const retry = (column: string, value: string, household = HOUSEHOLD) =>
      `INSERT INTO "provision_retries" ("household_id", "${column}") VALUES ('${household}', ${value})`;

    it.each<[string, string, string, string | number]>([
      ['app, vínculo ativo', ROLES.app, retry('requested_by_account_id', `'${ACCOUNT}'`), 1],
      ['app, sem conta', ROLES.app, retry('requested_by_account_id', 'NULL'), REFUSED],
      ['app, quem já saiu', ROLES.app, retry('requested_by_account_id', `'${LEFT_ACCOUNT}'`), REFUSED],
      [
        'app, outra Família',
        ROLES.app,
        retry('requested_by_account_id', `'${ACCOUNT}'`, OTHER_HOUSEHOLD),
        REFUSED,
      ],
      ['app, em nome do painel', ROLES.app, retry('requested_by_admin_id', `'${ADMIN_USER}'`), REFUSED],
      ['painel', ROLES.admin, retry('requested_by_admin_id', `'${ADMIN_USER}'`), 1],
      ['painel, em nome da conta', ROLES.admin, retry('requested_by_account_id', `'${ACCOUNT}'`), REFUSED],
      ['painel, sem quem pediu', ROLES.admin, retry('requested_by_admin_id', 'NULL'), REFUSED],
      ['provisioner', ROLES.provisioner, retry('requested_by_admin_id', 'NULL'), 1],
      ['papel desconhecido', UNKNOWN_ROLE, retry('requested_by_admin_id', `'${ADMIN_USER}'`), REFUSED],
    ])('nova tentativa: %s (%s)', async (_name, role, statement, expected) => {
      expect(await runAs(role, '', statement)).toBe(expected);
    });

    it('apagar a conta limpa a referência do convite usado', async () => {
      const deleted = await runAs(
        ROLES.provisioner,
        invite('titular', { ...USED, used_by_account_id: `'${LEFT_ACCOUNT}'` }),
        `DELETE FROM "accounts" WHERE "id" = '${LEFT_ACCOUNT}'`,
      );
      expect(deleted).toBe(1);
    });
  });
});
