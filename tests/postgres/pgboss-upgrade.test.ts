/**
 * Provas em Postgres real da troca do pg-boss 12.41.0 pelo 12.43.0 na fila do worker (EDU-275): o esquema sobe de 48
 * para 49 sem perder filas, agendamentos nem trabalhos, o índice feito em segundo plano termina (também depois de um
 * processo morto no meio) e a 12.41.0 volta a funcionar sobre o esquema 49.
 * Usa `DATABASE_URL` (superusuário), dados inventados e bancos temporários próprios, apagados ao terminar.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { PgBoss } from 'pg-boss';
import { PgBoss as PgBossOldClass } from 'pg-boss-12-41';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyCentralGrants, SYSTEM_DATABASES } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';
import { DEFAULT_TZ } from '@/domain/dates';
import { HEARTBEAT_CRON } from '@/worker/heartbeat';
import { jobData } from '@/worker/job-data';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

// Mesma API nas duas versões; os tipos de cada pacote são declarados à parte.
const PgBossOld = PgBossOldClass as unknown as typeof PgBoss;

const FAMILY = 'finah_pgbossup_family_test';
const CENTRAL = 'finah_pgbossup_central_test';
const CENTRAL_KILLED = 'finah_pgbossup_killed_test';
const TEST_DBS = [CENTRAL, CENTRAL_KILLED, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');

const HEARTBEAT = 'heartbeat';
const GENERATE = 'recurring-generate';
const INDEX_TASK = 'group_fetch_index_build';
const TEST_TIMEOUT = 180_000;
const INDEX_WAIT = { timeout: 90_000, interval: 250 };
const JOB_WAIT = { timeout: 30_000, interval: 250 };

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

/** Os três passos do deploy no central (dist/central.mjs). */
async function centralSteps(dbName: string): Promise<void> {
  await runCentralStep('prepare', urlFor(FAMILY), { dbName });
  await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), { dbName });
  await runCentralStep('grants', urlFor(FAMILY), { dbName });
}

/** As opções do worker (src/worker/index.ts). */
const bossOptions = (dbName: string) => ({
  connectionString: urlFor(dbName, ROLES.app, APP_PASS),
  schema: 'pgboss',
  createSchema: false,
  max: 4,
});

/** Sobe o pg-boss como o worker, roda `fn`, para, e exige que nenhum erro tenha sido emitido. */
async function withBoss(Boss: typeof PgBoss, dbName: string, fn: (boss: PgBoss) => Promise<void>) {
  const boss = new Boss(bossOptions(dbName));
  const errors: unknown[] = [];
  boss.on('error', (err) => errors.push(err));
  await boss.start();
  try {
    await fn(boss);
  } finally {
    await boss.stop({ graceful: true, timeout: 10_000 });
  }
  expect(errors).toEqual([]);
}

/** Filas e agendamentos como o worker cria ao subir. */
async function registerWorkerQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(HEARTBEAT);
  await boss.schedule(HEARTBEAT, HEARTBEAT_CRON, jobData(null), { tz: DEFAULT_TZ });
  await boss.createQueue(GENERATE);
  await boss.schedule(GENERATE, '5 0 * * *', jobData(null), { tz: DEFAULT_TZ });
}

/** Atende a fila e devolve os ids recebidos, na ordem. */
async function collect(boss: PgBoss, queue: string): Promise<string[]> {
  const seen: string[] = [];
  await boss.work(queue, { pollingIntervalSeconds: 0.5 }, async (jobs) => {
    seen.push(...jobs.map((j) => j.id));
  });
  return seen;
}

async function send(boss: PgBoss, queue: string, options = {}): Promise<string> {
  const id = await boss.send(queue, jobData(null), options);
  expect(id).toBeTruthy();
  return id!;
}

async function jobRow(sql: postgres.Sql, id: string) {
  const [row] = await sql<{ name: string; state: string; data: unknown }[]>`
    SELECT name, state::text AS state, data FROM pgboss.job WHERE id = ${id}
  `;
  return row;
}

async function waitCompleted(sql: postgres.Sql, id: string): Promise<void> {
  await expect.poll(async () => (await jobRow(sql, id))?.state, JOB_WAIT).toBe('completed');
}

async function schemaVersions(sql: postgres.Sql): Promise<number[]> {
  return (await sql<{ version: number }[]>`SELECT version FROM pgboss.version`).map((r) => r.version);
}

/** Tarefas em segundo plano da versão 49. */
async function indexTasks(sql: postgres.Sql) {
  return sql<{ id: string; name: string; status: string; error: string | null }[]>`
    SELECT id, name, status, error FROM pgboss.bam WHERE version = 49 ORDER BY created_on
  `;
}

/** `null` = o índice não existe. */
async function newIndexValid(sql: postgres.Sql): Promise<boolean | null> {
  const [row] = await sql<{ valid: boolean }[]>`
    SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass('pgboss.job_common_i18')
  `;
  return row?.valid ?? null;
}

async function expectIndexReady(sql: postgres.Sql): Promise<void> {
  await expect
    .poll(async () => (await indexTasks(sql)).map((t) => `${t.name} ${t.status}`), INDEX_WAIT)
    .toEqual([`${INDEX_TASK} completed`]);
  expect(await newIndexValid(sql)).toBe(true);
  const invalid = await sql`
    SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relnamespace = 'pgboss'::regnamespace AND NOT i.indisvalid
  `;
  expect([...invalid]).toEqual([]);
}

async function queuesAndSchedules(sql: postgres.Sql) {
  const queues = await sql`
    SELECT name, policy, retry_limit, retry_delay, retry_backoff, expire_seconds, retention_seconds, deletion_seconds,
           dead_letter, partition, table_name
      FROM pgboss.queue WHERE name IN (${HEARTBEAT}, ${GENERATE}) ORDER BY name
  `;
  const schedules =
    await sql`SELECT name, key, kind, cron, timezone, data, options FROM pgboss.schedule ORDER BY name, key`;
  return { queues: [...queues], schedules: [...schedules] };
}

/** Dono e permissões de cada tabela, índice, sequência, função e tipo de `pgboss`. */
async function ownership(sql: postgres.Sql) {
  const rows = await sql<{ entry: string; owner: string }[]>`
    SELECT format('class %s %s', c.relname, COALESCE(c.relacl, acldefault(
             CASE c.relkind WHEN 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))) AS entry,
           pg_get_userbyid(c.relowner) AS owner
      FROM pg_class c WHERE c.relnamespace = 'pgboss'::regnamespace
    UNION ALL
    SELECT format('proc %s %s', p.oid::regprocedure, COALESCE(p.proacl, acldefault('f', p.proowner))),
           pg_get_userbyid(p.proowner)
      FROM pg_proc p WHERE p.pronamespace = 'pgboss'::regnamespace
    UNION ALL
    SELECT format('type %s %s', t.typname, COALESCE(t.typacl, acldefault('T', t.typowner))),
           pg_get_userbyid(t.typowner)
      FROM pg_type t WHERE t.typnamespace = 'pgboss'::regnamespace
    ORDER BY 1
  `;
  return [...rows];
}

describe('troca do pg-boss 12.41.0 pelo 12.43.0 (EDU-275)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let killed: postgres.Sql;
  let systemDbsToRestore: string[] = [];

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
    await centralSteps(CENTRAL);
    await centralSteps(CENTRAL_KILLED);
    central = postgres(urlFor(CENTRAL), { max: 2, onnotice: () => {} });
    killed = postgres(urlFor(CENTRAL_KILLED), { max: 2, onnotice: () => {} });
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await central?.end({ timeout: 5 }).catch(() => {});
    await killed?.end({ timeout: 5 }).catch(() => {});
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

  it('os dois pacotes instalados são mesmo a 12.41.0 e a 12.43.0', () => {
    const versionOf = (name: string) =>
      (JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')) as { version: string }).version;
    expect(versionOf('pg-boss-12-41')).toBe('12.41.0');
    expect(versionOf('pg-boss')).toBe('12.43.0');
  });

  it(
    'sobe de 48 para 49, mantém filas, agendamentos e trabalhos, e aceita a volta da 12.41.0',
    async () => {
      // 1. Banco como a 12.41.0 deixa.
      let doneId = '';
      let waitingId = '';
      await withBoss(PgBossOld, CENTRAL, async (boss) => {
        await registerWorkerQueues(boss);
        await collect(boss, HEARTBEAT);
        doneId = await send(boss, HEARTBEAT);
        await waitCompleted(central, doneId);
        waitingId = await send(boss, GENERATE, { startAfter: 86_400 });
      });
      expect(await schemaVersions(central)).toEqual([48]);
      expect(await newIndexValid(central)).toBeNull();
      const waitingBefore = await jobRow(central, waitingId);
      expect(waitingBefore).toEqual({ name: GENERATE, state: 'created', data: jobData(null) });
      const before = await queuesAndSchedules(central);
      expect(before.queues).toHaveLength(2);
      expect(before.schedules.map((s) => [s.name, s.cron, s.timezone])).toEqual([
        [HEARTBEAT, HEARTBEAT_CRON, DEFAULT_TZ],
        [GENERATE, '5 0 * * *', DEFAULT_TZ],
      ]);

      // 2. O deploy repete os passos do central antes de subir a imagem nova.
      await centralSteps(CENTRAL);

      // 3 e 4. Subida da 12.43.0.
      await withBoss(PgBoss, CENTRAL, async (boss) => {
        expect(await schemaVersions(central)).toEqual([49]);
        await expectIndexReady(central);
        expect(await queuesAndSchedules(central)).toEqual(before);
        expect(await jobRow(central, waitingId)).toEqual(waitingBefore);

        await registerWorkerQueues(boss);
        expect(await queuesAndSchedules(central)).toEqual(before);
        const heartbeats = await collect(boss, HEARTBEAT);
        const generated = await collect(boss, GENERATE);
        await central`UPDATE pgboss.job SET start_after = now() WHERE id = ${waitingId}`;
        await waitCompleted(central, waitingId);
        const newId = await send(boss, HEARTBEAT);
        await waitCompleted(central, newId);
        await boss.createQueue('edu275-nova');
        const inNewQueue = await collect(boss, 'edu275-nova');
        const newQueueId = await send(boss, 'edu275-nova');
        await waitCompleted(central, newQueueId);

        expect(generated.filter((id) => id === waitingId)).toHaveLength(1);
        expect(inNewQueue).toEqual([newQueueId]);
        expect(heartbeats).toContain(newId);
        expect(heartbeats).not.toContain(doneId);
        expect((await jobRow(central, doneId))?.state).toBe('completed');
      });

      // 5. Tudo é de finah_app; repetir o deploy (com a conferência do catálogo) não muda nada.
      const owned = await ownership(central);
      expect(owned.length).toBeGreaterThan(0);
      expect(owned.filter((r) => r.owner !== ROLES.app)).toEqual([]);
      await centralSteps(CENTRAL);
      await applyCentralGrants(central, { requireAllTables: true });
      expect(await ownership(central)).toEqual(owned);

      // 6. Segunda subida: nada a refazer.
      const tasks = await indexTasks(central);
      await withBoss(PgBoss, CENTRAL, async () => {
        expect(await schemaVersions(central)).toEqual([49]);
      });
      expect(await indexTasks(central)).toEqual(tasks);

      // 7. Volta da imagem anterior com o banco em 49, e depois a nova outra vez.
      for (const Boss of [PgBossOld, PgBoss]) {
        await withBoss(Boss, CENTRAL, async (boss) => {
          await registerWorkerQueues(boss);
          for (const queue of [HEARTBEAT, GENERATE]) {
            const seen = await collect(boss, queue);
            const id = await send(boss, queue);
            await waitCompleted(central, id);
            expect(seen.filter((s) => s === id)).toHaveLength(1);
          }
        });
        expect(await schemaVersions(central)).toEqual([49]);
        expect(await queuesAndSchedules(central)).toEqual(before);
        expect(await indexTasks(central)).toEqual(tasks);
        expect(await newIndexValid(central)).toBe(true);
      }
    },
    TEST_TIMEOUT,
  );

  it(
    'processo morto no meio da criação do índice: a subida seguinte apaga o que sobrou, refaz e a fila funciona',
    async () => {
      await withBoss(PgBossOld, CENTRAL_KILLED, registerWorkerQueues);
      expect(await schemaVersions(killed)).toEqual([48]);
      // A busca por tarefas em segundo plano roda uma vez por minuto; o outro teste espera esse minuto de verdade.
      await killed`UPDATE pgboss.version SET bam_on = bam_on - interval '6 minutes'`;

      // Uma leitura aberta antes segura o fim do CREATE INDEX CONCURRENTLY, sem travar a migração.
      const reader = postgres(urlFor(CENTRAL_KILLED), { max: 1, onnotice: () => {} });
      let child: ChildProcess | undefined;
      try {
        await reader.unsafe('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await reader.unsafe('SELECT 1');

        child = spawn(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import { PgBoss } from 'pg-boss';
             const boss = new PgBoss(JSON.parse(process.env.BOSS_OPTIONS));
             boss.on('error', () => {});
             await boss.start();`,
          ],
          {
            env: { ...process.env, BOSS_OPTIONS: JSON.stringify(bossOptions(CENTRAL_KILLED)) },
            stdio: 'ignore',
          },
        );
        const builders = () => killed<{ pid: number }[]>`
          SELECT pid FROM pg_stat_progress_create_index WHERE datname = current_database()
        `;
        await expect
          .poll(async () => [(await builders()).length, await newIndexValid(killed)], INDEX_WAIT)
          .toEqual([1, false]);

        const exited = new Promise((resolve) => child!.once('exit', resolve));
        child.kill('SIGKILL');
        await exited;
        // O Postgres ainda terminaria o índice sozinho: cortar a sessão é o caso pior, com o índice pela metade.
        for (const { pid } of await builders()) await killed`SELECT pg_terminate_backend(${pid})`;
        await expect.poll(async () => (await builders()).length, JOB_WAIT).toBe(0);
      } finally {
        child?.kill('SIGKILL');
        await reader.unsafe('ROLLBACK').catch(() => {});
        await reader.end({ timeout: 5 });
      }

      expect(await schemaVersions(killed)).toEqual([49]);
      expect(await newIndexValid(killed)).toBe(false);
      const [stuck, ...others] = await indexTasks(killed);
      expect(others).toEqual([]);
      expect(stuck).toMatchObject({ name: INDEX_TASK, status: 'in_progress' });

      // O pg-boss só retoma a tarefa depois de 5 minutos: o teste recua os horários em vez de esperar.
      await killed`UPDATE pgboss.bam SET started_on = started_on - interval '6 minutes' WHERE id = ${stuck!.id}`;
      await killed`UPDATE pgboss.version SET bam_on = bam_on - interval '6 minutes'`;

      await withBoss(PgBoss, CENTRAL_KILLED, async (boss) => {
        await expectIndexReady(killed);
        expect((await indexTasks(killed)).map((t) => t.id)).toEqual([stuck!.id]);
        await collect(boss, HEARTBEAT);
        await waitCompleted(killed, await send(boss, HEARTBEAT));
      });
      await centralSteps(CENTRAL_KILLED);
    },
    TEST_TIMEOUT,
  );
});
