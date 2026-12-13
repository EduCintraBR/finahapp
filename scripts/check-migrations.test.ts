// pnpm check:migrations de ponta a ponta, num repositório git temporário: a base da comparação é o ponto em que a
// branch saiu (`git merge-base`), também com o histórico raso do CI.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts', 'check-migrations.ts');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Teste',
  GIT_AUTHOR_EMAIL: 'teste@example.com',
  GIT_COMMITTER_NAME: 'Teste',
  GIT_COMMITTER_EMAIL: 'teste@example.com',
};

const journal = (...tags: string[]) =>
  JSON.stringify({
    version: '7',
    dialect: 'postgresql',
    entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1_000 + idx, tag, breakpoints: true })),
  });

let dir: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
}

/** Grava as migrações (nome → SQL) com snapshot e diário, e faz um commit. */
function commitMigrations(cwd: string, migrations: [string, string][], message: string): void {
  mkdirSync(join(cwd, 'drizzle', 'meta'), { recursive: true });
  for (const [i, [tag, sql]] of migrations.entries()) {
    writeFileSync(join(cwd, 'drizzle', `${tag}.sql`), sql);
    writeFileSync(
      join(cwd, 'drizzle', 'meta', `${String(i).padStart(4, '0')}_snapshot.json`),
      `{"id":"s${i}"}`,
    );
  }
  writeFileSync(join(cwd, 'drizzle', 'meta', '_journal.json'), journal(...migrations.map(([tag]) => tag)));
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
}

function check(cwd: string, base: string) {
  const res = spawnSync(process.execPath, [TSX, SCRIPT, base], { cwd, env: GIT_ENV, encoding: 'utf8' });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

const INIT: [string, string] = ['0000_init', 'CREATE TABLE "a" ("id" uuid PRIMARY KEY);'];
const DEV_NEW: [string, string] = ['0001_dev', 'ALTER TABLE "a" ADD COLUMN "note" text;'];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'finah-check-migrations-'));
  git(dir, 'init', '-q', '-b', 'dev');
  commitMigrations(dir, [INIT], 'init');
  git(dir, 'checkout', '-qb', 'feature');
  git(dir, 'checkout', '-q', 'dev');
  commitMigrations(dir, [INIT, DEV_NEW], 'migração nova na dev');
  git(dir, 'checkout', '-q', 'feature');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('pnpm check:migrations compara com o ponto em que a branch saiu da base', () => {
  it('branch atrás da dev: migração nova da dev não aparece como apagada', () => {
    const res = check(dir, 'dev');
    expect(res.out).not.toContain('apagada');
    expect(res.code).toBe(0);
  });

  it('branch atrás da dev com migração nova destrutiva: o CI falha só por ela', () => {
    commitMigrations(dir, [INIT, ['0001_feature', 'DROP TABLE "a";']], 'migração da branch');
    const res = check(dir, 'dev');
    expect(res.code).toBe(1);
    expect(res.out).toContain('drizzle/0001_feature.sql: tem DROP TABLE.');
    expect(res.out).not.toContain('apagada');
  });

  it('sem histórico em comum com a base, falha com mensagem clara em vez de passar', () => {
    git(dir, 'checkout', '-q', '--orphan', 'solta');
    git(dir, 'commit', '-qm', 'sem pai');
    const res = check(dir, 'dev');
    expect(res.code).toBe(2);
    expect(res.out).toContain('git merge-base');
  });

  it('no CI (checkout do commit de merge com 2 níveis de histórico), HEAD^1 funciona e acha a migração nova', () => {
    git(dir, 'merge', '-q', '--ff-only', 'dev');
    commitMigrations(dir, [INIT, DEV_NEW, ['0002_feature', 'DROP TABLE "a";']], 'migração da branch');
    git(dir, 'checkout', '-q', 'dev');
    git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'feature');
    const shallow = join(dir, 'raso');
    execFileSync('git', ['clone', '-q', '--depth', '2', `file://${dir}`, shallow], { env: GIT_ENV });
    const res = check(shallow, 'HEAD^1');
    expect(res.out).toContain('drizzle/0002_feature.sql: tem DROP TABLE.');
    expect(res.out).not.toContain('apagada');
    expect(res.code).toBe(1);
  });

  it('E6: arquivo com GRANT ... TO PUBLIC em drizzle/ ou drizzle-central/ faz pnpm check:migrations falhar', () => {
    commitMigrations(
      dir,
      [INIT, ['0001_grant_public', 'GRANT SELECT ON TABLE "public"."a" TO PUBLIC;']],
      'grant public',
    );
    const res1 = check(dir, 'dev');
    expect(res1.code).toBe(1);
    expect(res1.out).toContain('drizzle/0001_grant_public.sql: abre permissão (GRANT ... TO PUBLIC)');

    mkdirSync(join(dir, 'drizzle-central', 'meta'), { recursive: true });
    writeFileSync(join(dir, 'drizzle-central', '0000_bad.sql'), 'ALTER ROLE finah_app WITH SUPERUSER;');
    const res2 = check(dir, 'dev');
    expect(res2.code).toBe(1);
    expect(res2.out).toContain('drizzle-central/0000_bad.sql: abre permissão (ALTER ROLE)');
  });
});
