// Conferência do .env do painel (EDU-97), sempre com valores fictícios.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, 'check-admin-env.sh');
const VALID = {
  POSTGRES_PASSWORD: 'p'.repeat(32),
  FINAH_APP_DB_PASSWORD: 'a'.repeat(32),
  FINAH_PROVISIONER_DB_PASSWORD: 'v'.repeat(32),
  AUTH_SECRET: 's'.repeat(44),
  FINAH_ADMIN_DB_PASSWORD: 'd'.repeat(32),
  ADMIN_AUTH_SECRET: 'x'.repeat(32),
  ADMIN_HOST: 'painel.exemplo.invalid:8443',
};

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'finah-admin-env-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(changes: Partial<typeof VALID> = {}) {
  const file = join(dir, 'env');
  const env = { ...VALID, ...changes };
  writeFileSync(
    file,
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
  );
  const r = spawnSync('bash', [SCRIPT, file], { encoding: 'utf8' });
  for (const value of Object.values(env))
    if (value.length >= 8) expect(r.stdout + r.stderr).not.toContain(value);
  return r;
}

describe('check-admin-env.sh', () => {
  it('passa com tudo certo', () => {
    expect(check().status).toBe(0);
    expect(check({ ADMIN_AUTH_SECRET: `"${VALID.ADMIN_AUTH_SECRET}"` }).status).toBe(0);
  });

  it.each([
    ['ADMIN_AUTH_SECRET igual a AUTH_SECRET', { ADMIN_AUTH_SECRET: VALID.AUTH_SECRET }],
    ['ADMIN_AUTH_SECRET igual a AUTH_SECRET', { ADMIN_AUTH_SECRET: `'${VALID.AUTH_SECRET}'` }],
    ['ADMIN_AUTH_SECRET precisa', { ADMIN_AUTH_SECRET: 'x'.repeat(31) }],
    ['ADMIN_AUTH_SECRET precisa', { ADMIN_AUTH_SECRET: '' }],
    ['FINAH_ADMIN_DB_PASSWORD precisa', { FINAH_ADMIN_DB_PASSWORD: 'curta' }],
    ['FINAH_ADMIN_DB_PASSWORD precisa', { FINAH_ADMIN_DB_PASSWORD: `${'d'.repeat(32)}@` }],
    ['igual a FINAH_APP_DB_PASSWORD', { FINAH_ADMIN_DB_PASSWORD: VALID.FINAH_APP_DB_PASSWORD }],
    ['igual a FINAH_ADMIN_DB_PASSWORD', { ADMIN_AUTH_SECRET: VALID.FINAH_ADMIN_DB_PASSWORD }],
    ['ADMIN_HOST não definida', { ADMIN_HOST: '' }],
  ])('recusa: %s', (message, changes) => {
    const r = check(changes);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(message);
  });
});
