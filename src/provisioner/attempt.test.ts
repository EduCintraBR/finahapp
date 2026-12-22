import type postgres from 'postgres';
import { describe, expect, it, vi } from 'vitest';
import { runAttempt } from './attempt';

/**
 * Conexão falsa, sem banco: duas Famílias em preparo, trava sempre livre e nenhuma pronta para tentar (a leitura da
 * Família volta vazia). Grava cada trava pedida para o teste ver quais Famílias o laço visitou.
 */
function fakeSql(onUnlock: (id: string) => void = () => {}) {
  const locked: string[] = [];
  const conn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (text.includes("from households where status='provisioning'"))
      return Promise.resolve([{ id: 'h1' }, { id: 'h2' }]);
    if (text.includes('pg_try_advisory_lock')) {
      locked.push(String(values[0]));
      return Promise.resolve([{ acquired: true }]);
    }
    if (text.includes('pg_advisory_unlock')) onUnlock(String(values[0]));
    return Promise.resolve([]);
  };
  const release = vi.fn();
  const sql = { reserve: async () => Object.assign(conn, { release }) } as unknown as postgres.Sql;
  return { sql, locked, release };
}

const base = { url: 'postgres://ficticio', report: async () => {}, log: () => {} };

describe('runAttempt e o aviso de parada (EDU-213)', () => {
  it('sem parada, visita as duas Famílias da fila', async () => {
    const { sql, locked, release } = fakeSql();
    expect(await runAttempt(sql, { ...base, running: () => true })).toBe(false);
    expect(locked).toEqual(['h1', 'h2']);
    expect(release).toHaveBeenCalledOnce();
  });

  it('parada pedida depois da 1ª Família: a 2ª não é tentada e a conexão volta ao pool', async () => {
    let running = true;
    const { sql, locked, release } = fakeSql((id) => {
      if (id === 'h1') running = false;
    });
    expect(await runAttempt(sql, { ...base, running: () => running })).toBe(false);
    expect(locked).toEqual(['h1']);
    expect(release).toHaveBeenCalledOnce();
  });

  it('parada pedida antes do laço: nenhuma Família é tentada', async () => {
    const { sql, locked, release } = fakeSql();
    expect(await runAttempt(sql, { ...base, running: () => false })).toBe(false);
    expect(locked).toEqual([]);
    expect(release).toHaveBeenCalledOnce();
  });
});
