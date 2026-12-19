import { describe, expect, it, vi } from 'vitest';
import type { ValidSession } from '@/server/auth/session-check';
import { UserError } from '@/server/context';
import type { AnyDB } from './client';
import {
  APP_CONNECTION_BUDGET,
  createHouseholdResolver,
  HOUSEHOLD_POOL_MAX,
  HouseholdMaintenanceError,
  type HouseholdPool,
  HouseholdUnavailableError,
  MAX_HOUSEHOLD_POOLS,
} from './household-db';
import { CENTRAL_POOL_MAX } from './central-client';
import { EXPECTED_SCHEMA_VERSION } from './schema-version';

const BASE_URL = 'postgres://finah_app:segredo-de-teste@db:5432/finah';

function session(n: number, over: Partial<ValidSession> = {}): ValidSession {
  return {
    id: `conta-${n}`,
    name: 'Teste',
    email: `t${n}@exemplo.test`,
    householdId: `familia-${n}`,
    dbName: `hh_teste_${n}`,
    householdStatus: 'active',
    schemaVersion: EXPECTED_SCHEMA_VERSION,
    ...over,
  };
}

/** Pool falso: o banco "atual" sai do caminho da URL (ou de `force`), e cada abertura fica registrada. */
function fakeOpen(force?: string) {
  const opened: { url: URL; pool: HouseholdPool; end: ReturnType<typeof vi.fn> }[] = [];
  const open = vi.fn((url: string) => {
    const parsed = new URL(url);
    const end = vi.fn(async () => {});
    const pool: HouseholdPool = {
      db: { fake: opened.length } as unknown as AnyDB,
      currentDatabase: async () => force ?? parsed.pathname.slice(1),
      end,
    };
    opened.push({ url: parsed, pool, end });
    return pool;
  });
  return { open, opened };
}

function setup(opts: { baseUrl?: string; maxPools?: number; force?: string } = {}) {
  const fake = fakeOpen(opts.force);
  const logs: string[] = [];
  const resolver = createHouseholdResolver({
    baseUrl: opts.baseUrl ?? BASE_URL,
    maxPools: opts.maxPools,
    open: fake.open,
    log: (l) => logs.push(l),
  });
  return { ...fake, logs, resolver };
}

describe('getHouseholdDb (EDU-83)', () => {
  it('C3 · abre como o usuário da URL base e troca só o caminho pelo banco da Família', async () => {
    const { resolver, opened } = setup();
    const db = await resolver.getHouseholdDb(session(1));
    expect(db).toBe(opened[0]!.pool.db);
    const url = opened[0]!.url;
    expect(url.username).toBe('finah_app');
    expect(url.host).toBe('db:5432');
    expect(url.pathname).toBe('/hh_teste_1');
  });

  it('C5 · 10 requisições paralelas da mesma Família abrem 1 pool só', async () => {
    const { resolver, open } = setup();
    const dbs = await Promise.all(Array.from({ length: 10 }, () => resolver.getHouseholdDb(session(1))));
    expect(open).toHaveBeenCalledTimes(1);
    expect(new Set(dbs).size).toBe(1);
    expect(resolver.size()).toBe(1);
  });

  it.each(['blocked', 'provisioning', 'suspended', 'leaving'])(
    'C1/C2 · Família %s é recusada sem abrir o banco dela',
    async (status) => {
      const { resolver, open } = setup();
      await expect(
        resolver.getHouseholdDb(session(1, { householdStatus: status as ValidSession['householdStatus'] })),
      ).rejects.toBeInstanceOf(HouseholdUnavailableError);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('C2 · com o cache quente, Família que vira blocked é recusada e o pool sai do cache e fecha', async () => {
    const { resolver, open, opened } = setup();
    await resolver.getHouseholdDb(session(1));
    expect(resolver.size()).toBe(1);

    await expect(resolver.getHouseholdDb(session(1, { householdStatus: 'blocked' }))).rejects.toBeInstanceOf(
      HouseholdUnavailableError,
    );
    expect(resolver.size()).toBe(0);
    expect(opened[0]!.end).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);

    // Volta a active: pool novo, nunca o que foi fechado.
    const db = await resolver.getHouseholdDb(session(1));
    expect(open).toHaveBeenCalledTimes(2);
    expect(db).toBe(opened[1]!.pool.db);
  });

  it.each([
    'postgres',
    'template0',
    'template1',
    'finah_central',
    'Finah',
    'a-b',
    '../x',
    '',
    'a'.repeat(64),
  ])('C3 · banco %j é recusado sem conectar', async (dbName) => {
    const { resolver, open } = setup();
    await expect(resolver.getHouseholdDb(session(1, { dbName }))).rejects.toBeInstanceOf(
      HouseholdUnavailableError,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('C3 · current_database diferente do esperado: recusa, fecha e não guarda o pool', async () => {
    const { resolver, opened } = setup({ force: 'outro_banco' });
    await expect(resolver.getHouseholdDb(session(1))).rejects.toBeInstanceOf(HouseholdUnavailableError);
    expect(opened[0]!.end).toHaveBeenCalledTimes(1);
    expect(resolver.size()).toBe(0);
  });

  it('C1 · id solto não é aceito (nem compila)', async () => {
    const { resolver, open } = setup();
    // @ts-expect-error -- só a sessão validada entra; um householdId cru não compila.
    await expect(resolver.getHouseholdDb('familia-1')).rejects.toBeInstanceOf(HouseholdUnavailableError);
    expect(open).not.toHaveBeenCalled();
  });

  it('db_name mudou para a mesma Família: fecha o pool antigo e abre o novo', async () => {
    const { resolver, opened } = setup();
    await resolver.getHouseholdDb(session(1));
    await resolver.getHouseholdDb(session(1, { dbName: 'hh_teste_novo' }));
    expect(opened[0]!.end).toHaveBeenCalledTimes(1);
    expect(opened[1]!.url.pathname).toBe('/hh_teste_novo');
    expect(resolver.size()).toBe(1);
  });

  it('teto: 30 Famílias em sequência não passam de 40 conexões do app; a mais antiga fecha primeiro', async () => {
    expect(MAX_HOUSEHOLD_POOLS * HOUSEHOLD_POOL_MAX + CENTRAL_POOL_MAX).toBeLessThanOrEqual(
      APP_CONNECTION_BUDGET,
    );
    const { resolver, opened } = setup();
    for (let n = 1; n <= 30; n++) {
      await resolver.getHouseholdDb(session(n));
      expect(resolver.size() * HOUSEHOLD_POOL_MAX + CENTRAL_POOL_MAX).toBeLessThanOrEqual(
        APP_CONNECTION_BUDGET,
      );
      if (n === MAX_HOUSEHOLD_POOLS + 1) expect(opened[0]!.end).toHaveBeenCalledTimes(1);
    }
    expect(resolver.size()).toBe(MAX_HOUSEHOLD_POOLS);
    const open = opened.filter((o) => o.end.mock.calls.length === 0);
    expect(open.map((o) => o.url.pathname)).toEqual(
      Array.from({ length: MAX_HOUSEHOLD_POOLS }, (_, i) => `/hh_teste_${30 - MAX_HOUSEHOLD_POOLS + 1 + i}`),
    );
  });

  it('LRU: a Família usada por último não é a que sai', async () => {
    const { resolver, opened } = setup({ maxPools: 2 });
    await resolver.getHouseholdDb(session(1));
    await resolver.getHouseholdDb(session(2));
    await resolver.getHouseholdDb(session(1));
    await resolver.getHouseholdDb(session(3));
    expect(opened[0]!.end).not.toHaveBeenCalled();
    expect(opened[1]!.end).toHaveBeenCalledTimes(1);
  });

  it('C6 · erro genérico ao usuário e log só com o id da Família, sem banco nem URL', async () => {
    const { resolver, logs } = setup({ force: 'outro_banco' });
    const err = await resolver.getHouseholdDb(session(7)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserError);
    expect((err as Error).message).toBe('Família indisponível.');
    await resolver.getHouseholdDb(session(8, { householdStatus: 'blocked' })).catch(() => {});
    await resolver.getHouseholdDb(session(9, { dbName: 'finah_central' })).catch(() => {});
    const all = [(err as Error).message, ...logs].join('\n');
    for (const secret of ['hh_teste_7', 'finah_central', 'segredo-de-teste', 'postgres://', 'db:5432']) {
      expect(all).not.toContain(secret);
    }
    expect(logs.some((l) => l.includes('familia-7'))).toBe(true);
  });

  it.each([
    'dbname=finah_central',
    'database=postgres',
    'DBNAME=finah_central',
    'user=finah',
    'username=finah',
    'password=x',
    'host=outro-host',
    'port=9999',
    'options=-c%20role=finah',
    'search_path=pg_catalog',
  ])('C3 · query param %s na URL base é recusado sem conectar e sem vazar no log', async (qs) => {
    const { resolver, open, logs } = setup({ baseUrl: `${BASE_URL}?${qs}` });
    await expect(resolver.getHouseholdDb(session(1))).rejects.toBeInstanceOf(HouseholdUnavailableError);
    expect(open).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain('segredo-de-teste');
    expect(logs.join('\n')).not.toContain('postgres://');
  });

  it('C3 · mantém só sslmode/connect_timeout e remove parâmetros extras e hash da URL', async () => {
    const { resolver, opened } = setup({
      baseUrl: `${BASE_URL}?sslmode=require&connect_timeout=5&extra=ignorado#frag`,
    });
    await resolver.getHouseholdDb(session(1));
    const url = opened[0]!.url;
    expect(url.pathname).toBe('/hh_teste_1');
    expect(url.search).toBe('?sslmode=require&connect_timeout=5');
    expect(url.hash).toBe('');
  });
});

describe('getHouseholdDb · Família em manutenção (EDU-128)', () => {
  it.each([null, '0000_versao_antiga', `${EXPECTED_SCHEMA_VERSION}_x`, ''])(
    'M1 · versão %j diferente da imagem: recusa sem abrir pool',
    async (schemaVersion) => {
      const { resolver, open } = setup();
      const err = await resolver.getHouseholdDb(session(1, { schemaVersion })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HouseholdMaintenanceError);
      expect(err).toBeInstanceOf(HouseholdUnavailableError);
      expect(err).toBeInstanceOf(UserError);
      expect(open).not.toHaveBeenCalled();
      expect(resolver.size()).toBe(0);
    },
  );

  it('M1 · com o cache quente, Família que fica atrasada sai do cache e o pool fecha', async () => {
    const { resolver, open, opened } = setup();
    await resolver.getHouseholdDb(session(1));
    expect(resolver.size()).toBe(1);

    await expect(resolver.getHouseholdDb(session(1, { schemaVersion: null }))).rejects.toBeInstanceOf(
      HouseholdMaintenanceError,
    );
    expect(resolver.size()).toBe(0);
    expect(opened[0]!.end).toHaveBeenCalledTimes(1);

    // Migrada de novo: pool novo, nunca o que foi fechado.
    const db = await resolver.getHouseholdDb(session(1));
    expect(open).toHaveBeenCalledTimes(2);
    expect(db).toBe(opened[1]!.pool.db);
  });

  it('M3 · Família atrasada não abre nada; a atualizada segue funcionando', async () => {
    const { resolver, open, opened } = setup();
    await expect(resolver.getHouseholdDb(session(1, { schemaVersion: null }))).rejects.toBeInstanceOf(
      HouseholdMaintenanceError,
    );
    const db = await resolver.getHouseholdDb(session(2));
    expect(open).toHaveBeenCalledTimes(1);
    expect(opened[0]!.url.pathname).toBe('/hh_teste_2');
    expect(db).toBe(opened[0]!.pool.db);
  });

  it('M2/C6 · mensagem genérica; nem a versão nem o banco saem no erro ou no log', async () => {
    const { resolver, logs } = setup();
    const err = await resolver
      .getHouseholdDb(session(7, { schemaVersion: '0003_versao_secreta' }))
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe('Família em manutenção.');
    const all = [(err as Error).message, ...logs].join('\n');
    for (const secret of ['0003_versao_secreta', EXPECTED_SCHEMA_VERSION, 'hh_teste_7', 'postgres://']) {
      expect(all).not.toContain(secret);
    }
    expect(logs.some((l) => l.includes('familia-7'))).toBe(true);
  });

  it('Família fora de active continua com o erro de indisponível, não o de manutenção', async () => {
    const { resolver } = setup();
    const err = await resolver
      .getHouseholdDb(session(1, { householdStatus: 'blocked', schemaVersion: null }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HouseholdUnavailableError);
    expect(err).not.toBeInstanceOf(HouseholdMaintenanceError);
  });
});
