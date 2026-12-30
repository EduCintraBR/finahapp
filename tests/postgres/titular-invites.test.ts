/**
 * Comando de convite de titular (EDU-253) em Postgres real: o comando como `finah_provisioner` e o aceite como
 * `finah_app`, com permissões e gatilhos de verdade. Bancos temporários próprios, apagados no fim.
 */
import { randomBytes } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_DATABASES } from '@/db/central';
import * as centralSchema from '@/db/central-schema';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';
import { runInviteCli } from '@/provisioner/convite';
import { createTitularInvite, listTitularInvites, revokeTitularInvite } from '@/provisioner/invites';
import { MAX_HOUSEHOLDS, occupiedSlots } from '@/provisioner/requests';
import { acceptInvite } from '@/server/auth/accept-invite';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { hashInviteToken } from '@/server/titular-invites';

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_edu253_central_test';
const FAMILY = 'finah_edu253_family_test';
const TEST_DBS = [CENTRAL, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const PASSWORD = 'quatro tijolos azuis';
const REFUSED = { ok: false, reason: 'refused' };
const NO_INVITE = '00000000-0000-4000-8000-000000000000';

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

describe('comando de convite de titular em Postgres real (EDU-253)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let prov: postgres.Sql;
  let app: postgres.Sql;
  let systemDbsToRestore: string[] = [];
  let n = 0;

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    // O passo `prepare` tira o CONNECT de PUBLIC dos bancos do sistema: o afterAll devolve.
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')`;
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
    await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    central = postgres(urlFor(CENTRAL), { max: 2, onnotice: () => {} });
    prov = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 6, onnotice: () => {} });
    app = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 4, onnotice: () => {} });
  }, 60_000);

  beforeEach(async () => {
    await central.unsafe(
      'TRUNCATE invites, memberships, households, accounts, account_audit, admin_audit CASCADE',
    );
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 }).catch(() => {});
    await prov?.end({ timeout: 5 }).catch(() => {});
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
  }, 60_000);

  const accept = (token: string) =>
    acceptInvite(
      drizzle(app, { schema: centralSchema }),
      new LoginRateLimiter(),
      {
        token,
        name: 'Pessoa Fictícia',
        email: `comando${++n}@example.com`,
        password: PASSWORD,
        passwordRepeat: PASSWORD,
        ip: '127.0.0.1',
      },
      randomBytes(32),
    );

  const fillHouseholds = (count: number) =>
    central`INSERT INTO households (status) SELECT 'active' FROM generate_series(1, ${count}::int)`;

  const stateOf = async (id: string) =>
    (await listTitularInvites(prov)).invites.find((i) => i.id === id)?.state;

  const audits = () =>
    central<{ action: string; detail: unknown }[]>`SELECT action, detail FROM admin_audit ORDER BY id`;

  it('cria com 72 h, guarda só o hash e o link serve uma vez', async () => {
    const invite = (await createTitularInvite(prov))!;
    const [row] = await central`
      SELECT token_hash, kind, extract(epoch FROM expires_at - created_at)::float8 AS seconds, i::text AS whole
        FROM invites i`;
    expect(row).toMatchObject({ token_hash: hashInviteToken(invite.token), kind: 'titular' });
    // `created_at` é o início da transação; `expires_at` conta do relógio, instantes depois.
    expect(row!.seconds).toBeGreaterThanOrEqual(72 * 3600);
    expect(row!.seconds).toBeLessThan(72 * 3600 + 30);
    expect(row!.whole).not.toContain(invite.token);
    expect(await stateOf(invite.id)).toBe('open');

    const both = await Promise.all([accept(invite.token), accept(invite.token)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await accept(invite.token)).toEqual(REFUSED);
    expect(await stateOf(invite.id)).toBe('awaiting_mfa');
    expect(await occupiedSlots(prov)).toBe(1);

    expect(await revokeTitularInvite(prov, invite.id)).toEqual({ revoked: false, state: 'awaiting_mfa' });
    const log = await audits();
    expect(log).toEqual([
      { action: 'titular_invite_created', detail: { inviteId: invite.id, via: 'command' } },
    ]);
  });

  it('revogado não serve mais, libera a vaga e não revoga duas vezes', async () => {
    const invite = (await createTitularInvite(prov))!;
    expect(await occupiedSlots(prov)).toBe(1);
    expect(await revokeTitularInvite(prov, invite.id)).toEqual({ revoked: true });
    expect(await occupiedSlots(prov)).toBe(0);
    expect(await accept(invite.token)).toEqual(REFUSED);
    expect(await revokeTitularInvite(prov, invite.id)).toEqual({ revoked: false, state: 'revoked' });
    expect((await audits()).map((a) => a.action)).toEqual([
      'titular_invite_created',
      'titular_invite_revoked',
    ]);
  });

  it('vencido não serve mais, libera a vaga e não há o que revogar', async () => {
    const invite = (await createTitularInvite(prov))!;
    await central`UPDATE invites SET expires_at = clock_timestamp() - interval '1 second' WHERE id = ${invite.id}`;
    expect(await accept(invite.token)).toEqual(REFUSED);
    expect(await stateOf(invite.id)).toBe('expired');
    expect(await occupiedSlots(prov)).toBe(0);
    expect(await revokeTitularInvite(prov, invite.id)).toEqual({ revoked: false, state: 'expired' });
  });

  it('convite de cônjuge e id desconhecido não são tocados', async () => {
    const [house] = await central<{ id: string }[]>`
      INSERT INTO households (status) VALUES ('active') RETURNING id`;
    const [spouse] = await central<{ id: string }[]>`
      INSERT INTO invites (token_hash, kind, household_id, expires_at)
      VALUES (${'c'.repeat(64)}, 'conjuge', ${house!.id}, clock_timestamp() + interval '1 day')
      RETURNING id`;
    for (const id of [spouse!.id, NO_INVITE]) {
      expect(await revokeTitularInvite(prov, id)).toEqual({ revoked: false, state: 'not_found' });
    }
    expect(
      (await central`SELECT revoked_at FROM invites WHERE id = ${spouse!.id}`)[0]!.revoked_at,
    ).toBeNull();
    expect(await audits()).toHaveLength(0);
  });

  it('limite de 10: Famílias e convites contam juntos; revogar abre uma vaga', async () => {
    await fillHouseholds(MAX_HOUSEHOLDS - 1);
    const last = (await createTitularInvite(prov))!;
    expect(last.occupied).toBe(10);
    expect(await createTitularInvite(prov)).toBeNull();
    expect(await listTitularInvites(prov)).toMatchObject({ occupied: 10, invites: [{ id: last.id }] });

    expect(await revokeTitularInvite(prov, last.id)).toEqual({ revoked: true });
    expect(await createTitularInvite(prov)).not.toBeNull();
  });

  it('seis criações ao mesmo tempo com 9 vagas ocupadas: só uma passa', async () => {
    await fillHouseholds(MAX_HOUSEHOLDS - 1);
    const made = await Promise.all(Array.from({ length: 6 }, () => createTitularInvite(prov)));
    expect(made.filter(Boolean)).toHaveLength(1);
    expect(await occupiedSlots(prov)).toBe(10);
  });

  it('revogar e aceitar ao mesmo tempo: exatamente um vence', async () => {
    for (let round = 0; round < 5; round++) {
      const invite = (await createTitularInvite(prov))!;
      const [accepted, revoked] = await Promise.all([
        accept(invite.token),
        revokeTitularInvite(prov, invite.id),
      ]);
      expect([accepted.ok, revoked.revoked].filter(Boolean)).toHaveLength(1);
      expect(await stateOf(invite.id)).toBe(accepted.ok ? 'awaiting_mfa' : 'revoked');
    }
  });

  it('o comando inteiro: criar, listar e revogar; outro papel é recusado', async () => {
    const run = async (args: string[], user: string, password: string) => {
      const lines: string[] = [];
      const push = (line: string) => void lines.push(line);
      const open = () => postgres(urlFor(CENTRAL, user, password), { max: 1, onnotice: () => {} });
      return { code: await runInviteCli(args, { open, out: push, err: push }), text: lines.join('\n') };
    };
    const asProv = (...args: string[]) => run(args, ROLES.provisioner, PROV_PASS);

    const created = await asProv('criar', 'https://app.example.com');
    expect(created.code).toBe(0);
    const token = /^https:\/\/app\.example\.com\/convite#([\w-]{43})$/m.exec(created.text)![1]!;
    const id = /revogar ([0-9a-f-]{36})$/m.exec(created.text)![1]!;

    const listed = await asProv('listar');
    expect(listed.code).toBe(0);
    expect(listed.text).toMatch(new RegExp(`^${id} .* aberto$`, 'm'));
    expect(listed.text).not.toContain(token);

    expect((await asProv('revogar', id)).code).toBe(0);
    expect((await asProv('revogar', id)).code).toBe(1);
    expect(await accept(token)).toEqual(REFUSED);

    expect((await run(['criar', 'https://app.example.com'], ROLES.app, APP_PASS)).code).toBe(1);
    expect((await listTitularInvites(prov)).invites).toHaveLength(1);
  });
});
