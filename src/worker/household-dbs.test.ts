import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AnyDB } from '@/db/client';
import postgres from 'postgres';
import { HOUSEHOLD_IDLE_TIMEOUT_S } from '@/db/household-db';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import {
  forEachHousehold as forEachHouseholdRaw,
  type ForEachHouseholdOptions,
  openWorkerPool,
  WORKER_POOL_OPTIONS,
  type WorkerHousehold,
  type WorkerPool,
} from './household-dbs';
import { runGenerationJob } from './jobs-status';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const BASE = 'postgres://finah_app:x@db:5432/finah';

/** Pool de mentira: `db` é o nome do banco; registra aberturas e fechamentos. */
function fakeOpen(opts: { currentDb?: (dbName: string) => string } = {}) {
  const opened: string[] = [];
  const ended: string[] = [];
  const open = (url: string): WorkerPool => {
    const dbName = new URL(url).pathname.slice(1);
    opened.push(url);
    return {
      db: dbName as unknown as AnyDB,
      currentDatabase: async () => (opts.currentDb ?? ((n) => n))(dbName),
      end: async () => {
        ended.push(dbName);
      },
    };
  };
  return { open, opened, ended };
}

const hh = (
  householdId: string,
  dbName: string,
  status = 'active',
  schemaVersion: string | null = EXPECTED_SCHEMA_VERSION,
): WorkerHousehold => ({ householdId, dbName, status, schemaVersion });

/** `reload` padrão: o central devolve a mesma linha da lista. */
const forEachHousehold = <T>(
  options: Omit<ForEachHouseholdOptions<T>, 'households' | 'reload'> & {
    households: WorkerHousehold[];
    reload?: ForEachHouseholdOptions<T>['reload'];
  },
) =>
  forEachHouseholdRaw<T>({
    reload: async (id) => options.households.find((h) => h.householdId === id),
    ...options,
  });

describe('forEachHousehold (EDU-85, H3/H4)', () => {
  it('erro numa Família não impede a seguinte; o log leva só id e código; todo pool fecha', async () => {
    const fake = fakeOpen();
    const lines: string[] = [];
    const ran: string[] = [];
    const results = await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa'), hh(B, 'hh_bbbbbbbbbbbb', 'blocked')],
      baseUrl: BASE,
      open: fake.open,
      log: (l) => lines.push(l),
      run: async (db, householdId) => {
        ran.push(householdId);
        if (householdId === A) {
          throw Object.assign(new Error('Mercado Fictício R$ 1.234,56 postgres://finah_app:x@db/hh'), {
            code: '23514',
          });
        }
        return String(db);
      },
    });
    expect(ran).toEqual([A, B]);
    expect(results).toEqual([
      { householdId: A, ok: false },
      { householdId: B, ok: true, value: 'hh_bbbbbbbbbbbb' },
    ]);
    expect(lines).toEqual([`[worker] Família ${A} falhou: Error 23514`]);
    expect(fake.ended).toEqual(['hh_aaaaaaaaaaaa', 'hh_bbbbbbbbbbbb']);
  });

  it('uma Família por vez: a seguinte só abre depois de a anterior fechar', async () => {
    const fake = fakeOpen();
    const events: string[] = [];
    await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa'), hh(B, 'hh_bbbbbbbbbbbb')],
      baseUrl: BASE,
      open: (url) => {
        const pool = fake.open(url);
        events.push(`abre ${String(pool.db)}`);
        return { ...pool, end: async (t) => (events.push(`fecha ${String(pool.db)}`), pool.end(t)) };
      },
      log: () => {},
      run: async (db) => {
        events.push(`roda ${String(db)}`);
      },
    });
    expect(events).toEqual([
      'abre hh_aaaaaaaaaaaa',
      'roda hh_aaaaaaaaaaaa',
      'fecha hh_aaaaaaaaaaaa',
      'abre hh_bbbbbbbbbbbb',
      'roda hh_bbbbbbbbbbbb',
      'fecha hh_bbbbbbbbbbbb',
    ]);
  });

  it('pula provisioning, deleting e deleted sem abrir conexão', async () => {
    const fake = fakeOpen();
    const ran: string[] = [];
    const results = await forEachHousehold({
      households: [
        hh(A, 'hh_aaaaaaaaaaaa', 'provisioning'),
        hh(B, 'hh_bbbbbbbbbbbb', 'deleting'),
        hh(C, 'hh_cccccccccccc', 'deleted'),
      ],
      baseUrl: BASE,
      open: fake.open,
      log: () => {},
      run: async (_db, id) => ran.push(id),
    });
    expect(results).toEqual([]);
    expect(ran).toEqual([]);
    expect(fake.opened).toEqual([]);
  });

  it.each(['postgres', 'template0', 'template1', 'finah_central', 'Outro-Banco', '../x', 'a b'])(
    'recusa o banco "%s" sem abrir conexão',
    async (dbName) => {
      const fake = fakeOpen();
      const lines: string[] = [];
      const results = await forEachHousehold({
        households: [hh(A, dbName)],
        baseUrl: BASE,
        open: fake.open,
        log: (l) => lines.push(l),
        run: async () => 'rodou',
      });
      expect(results).toEqual([{ householdId: A, ok: false }]);
      expect(fake.opened).toEqual([]);
      expect(lines).toEqual([`[worker] Família ${A} recusada: banco recusado`]);
    },
  );

  it('current_database() diferente do esperado: não roda e fecha o pool', async () => {
    const fake = fakeOpen({ currentDb: () => 'finah_central' });
    const results = await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa')],
      baseUrl: BASE,
      open: fake.open,
      log: () => {},
      run: async () => 'rodou',
    });
    expect(results).toEqual([{ householdId: A, ok: false }]);
    expect(fake.ended).toEqual(['hh_aaaaaaaaaaaa']);
  });

  it('a URL troca só o caminho: usuário, servidor e porta vêm da base; query perigosa é recusada', async () => {
    const fake = fakeOpen();
    await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa')],
      baseUrl: BASE,
      open: fake.open,
      log: () => {},
      run: async () => null,
    });
    expect(fake.opened).toEqual(['postgres://finah_app:x@db:5432/hh_aaaaaaaaaaaa']);

    const bad = fakeOpen();
    const lines: string[] = [];
    const results = await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa')],
      baseUrl: `${BASE}?user=postgres`,
      open: bad.open,
      log: (l) => lines.push(l),
      run: async () => null,
    });
    expect(results).toEqual([{ householdId: A, ok: false }]);
    expect(bad.opened).toEqual([]);
    expect(lines.join('\n')).not.toContain('postgres://');
  });

  it('nenhuma Família para gerar: avisa no log em vez de passar calado', async () => {
    const lines: string[] = [];
    const results = await forEachHousehold({
      households: [],
      baseUrl: BASE,
      open: fakeOpen().open,
      log: (l) => lines.push(l),
      run: async () => 'rodou',
    });
    expect(results).toEqual([]);
    expect(lines).toEqual(['[worker] nenhuma Família ativa ou bloqueada para gerar']);
  });

  it('vale a linha relida, não a da lista: a que mudou no meio da rodada não abre', async () => {
    const fake = fakeOpen();
    const lines: string[] = [];
    const now = new Map<string, WorkerHousehold>([
      [A, hh(A, 'hh_aaaaaaaaaaaa', 'deleting')],
      [C, hh(C, 'hh_cccccccccccc', 'blocked')],
    ]);
    const results = await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa'), hh(B, 'hh_bbbbbbbbbbbb'), hh(C, 'hh_cccccccccccc')],
      reload: async (id) => now.get(id),
      baseUrl: BASE,
      open: fake.open,
      log: (l) => lines.push(l),
      run: async (db) => String(db),
    });
    expect(results).toEqual([{ householdId: C, ok: true, value: 'hh_cccccccccccc' }]);
    expect(fake.opened.map((u) => new URL(u).pathname)).toEqual(['/hh_cccccccccccc']);
    expect(lines).toEqual([
      `[worker] Família ${A} pulada: status deleting`,
      `[worker] Família ${B} pulada: não existe mais`,
    ]);
  });

  it.each([
    ['sem versão', 'active', null],
    ['atrás', 'active', '0000_versao_antiga'],
    ['à frente', 'active', '9999_versao_futura'],
    ['bloqueada e atrás', 'blocked', '0000_versao_antiga'],
  ])(
    'em manutenção (%s): não abre o banco, conta como falha e a seguinte gera',
    async (_name, status, version) => {
      const fake = fakeOpen();
      const lines: string[] = [];
      const results = await forEachHousehold({
        households: [hh(A, 'hh_aaaaaaaaaaaa', status, version), hh(B, 'hh_bbbbbbbbbbbb', 'blocked')],
        baseUrl: BASE,
        open: fake.open,
        log: (l) => lines.push(l),
        run: async (db) => String(db),
      });
      expect(results).toEqual([
        { householdId: A, ok: false },
        { householdId: B, ok: true, value: 'hh_bbbbbbbbbbbb' },
      ]);
      expect(fake.opened.map((u) => new URL(u).pathname)).toEqual(['/hh_bbbbbbbbbbbb']);
      // Sem versão nem nome do banco no log.
      expect(lines).toEqual([`[worker] Família ${A} em manutenção: pulada`]);
    },
  );

  it('em dia na lista e atrás na releitura: vale a releitura, não abre', async () => {
    const fake = fakeOpen();
    const results = await forEachHousehold({
      households: [hh(A, 'hh_aaaaaaaaaaaa')],
      reload: async (id) => hh(id, 'hh_aaaaaaaaaaaa', 'active', '0000_versao_antiga'),
      baseUrl: BASE,
      open: fake.open,
      log: () => {},
      run: async () => 'rodou',
    });
    expect(results).toEqual([{ householdId: A, ok: false }]);
    expect(fake.opened).toEqual([]);
  });

  it('no status da geração, Família em manutenção é 1 erro em cada gerador e a outra é contada', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'finah-household-dbs-'));
    try {
      const status = await runGenerationJob({
        runAll: () =>
          forEachHousehold({
            households: [hh(A, 'hh_aaaaaaaaaaaa', 'active', null), hh(B, 'hh_bbbbbbbbbbbb')],
            baseUrl: BASE,
            open: fakeOpen().open,
            log: () => {},
            run: async () => ({
              recurring: { ok: true, created: 3, failed: 0 },
              benefits: { ok: true, created: 1, failed: 0 },
            }),
          }),
        statusFile: join(dir, 'worker-jobs.json'),
        now: () => 1_765_000_000_000,
        log: () => {},
        error: () => {},
      });
      expect(status).toEqual({
        timestamp: 1_765_000_000,
        recurring: { ok: false, created: 3, failed: 1 },
        benefits: { ok: false, created: 1, failed: 1 },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('releitura que falha ou pool que não fecha não param a Família seguinte', async () => {
    const fake = fakeOpen();
    const lines: string[] = [];
    const rows = [hh(A, 'hh_aaaaaaaaaaaa'), hh(B, 'hh_bbbbbbbbbbbb'), hh(C, 'hh_cccccccccccc')];
    const results = await forEachHousehold({
      households: rows,
      reload: async (id) => {
        if (id === A) throw Object.assign(new Error('postgres://db/finah'), { code: '57P01' });
        return rows.find((h) => h.householdId === id);
      },
      baseUrl: BASE,
      open: (url) => ({ ...fake.open(url), end: () => Promise.reject(new Error('não fechou')) }),
      log: (l) => lines.push(l),
      run: async (db) => String(db),
    });
    expect(results).toEqual([
      { householdId: A, ok: false },
      { householdId: B, ok: true, value: 'hh_bbbbbbbbbbbb' },
      { householdId: C, ok: true, value: 'hh_cccccccccccc' },
    ]);
    expect(lines).toEqual([`[worker] Família ${A} falhou: Error 57P01`]);
  });

  it('id fora do formato UUID é recusado sem ir para o log', async () => {
    const fake = fakeOpen();
    const lines: string[] = [];
    const results = await forEachHousehold({
      households: [hh('../segredo', 'hh_aaaaaaaaaaaa')],
      baseUrl: BASE,
      open: fake.open,
      log: (l) => lines.push(l),
      run: async () => null,
    });
    expect(results).toEqual([]);
    expect(fake.opened).toEqual([]);
    expect(lines).toEqual(['[worker] Família com id inválido recusada']);
  });
});

describe('pool do worker (EDU-85, requisito da EDU-95)', () => {
  it('fecha a conexão parada em até 60 s, como o app, com 1 conexão só', () => {
    expect(WORKER_POOL_OPTIONS.max).toBe(1);
    expect(WORKER_POOL_OPTIONS.idle_timeout).toBeGreaterThan(0);
    expect(WORKER_POOL_OPTIONS.idle_timeout).toBeLessThanOrEqual(60);
    expect(HOUSEHOLD_IDLE_TIMEOUT_S).toBeGreaterThan(0);
    expect(HOUSEHOLD_IDLE_TIMEOUT_S).toBeLessThanOrEqual(60);
    expect(WORKER_POOL_OPTIONS.connection.statement_timeout).toBeGreaterThan(0);
  });

  it('openWorkerPool passa max, idle_timeout e statement_timeout ao driver', async () => {
    const client = Object.assign(vi.fn(), {
      end: vi.fn(async () => {}),
      options: { parsers: {}, serializers: {} },
    });
    const connect = vi.fn(() => client) as unknown as typeof postgres;
    const pool = openWorkerPool('postgres://finah_app@db:5432/hh_x', connect);
    expect(connect).toHaveBeenCalledWith(
      'postgres://finah_app@db:5432/hh_x',
      expect.objectContaining(WORKER_POOL_OPTIONS),
    );
    await pool.end(5);
    expect(client.end).toHaveBeenCalledWith({ timeout: 5 });
  });
});
