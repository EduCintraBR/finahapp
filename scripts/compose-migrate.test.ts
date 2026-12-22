/**
 * Bloco das Famílias do serviço `migrate` do docker-compose.yml (EDU-86a/EDU-136), rodado de verdade em `sh -ec`
 * com um `node` de mentira no PATH: ordem dos passos, credencial de cada um e código de saída.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const COMPOSE = readFileSync(join(import.meta.dirname, '..', 'docker-compose.yml'), 'utf8');

/** O `if [ -f dist/households.mjs ] ... fi` do `command` do serviço `migrate`, com `$$` já trocado por `$`. */
function householdsBlock(): string {
  const lines = COMPOSE.split('\n');
  const start = lines.findIndex((l) => l.trim() === 'if [ -f dist/households.mjs ]; then');
  const end = lines.findIndex((l, i) => i > start && l.trim() === 'fi');
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return lines
    .slice(start, end + 1)
    .map((l) => l.replace(/^ {8}/, ''))
    .join('\n')
    .replaceAll('$$', '$');
}

// `node dist/households.mjs <passo>`: grava passo e credencial e sai com o código pedido em RC_<passo>.
// Variável de outro papel que siga definida depois do `unset` da subshell: grava `vazou:` e sai com 97.
const FAKE_NODE = `#!/bin/sh
step="$2"
case "$DATABASE_URL" in admin*) who=admin ;; prov*) who=prov ;; *) who=outro ;; esac
case "$step" in migrate) other=ADMIN_DATABASE_URL ;; *) other=PROVISIONER_DATABASE_URL ;; esac
leak=""
for v in $other FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; do
  eval "isset=\\\${$v+x}"
  [ -z "$isset" ] || leak="$leak $v"
done
if [ -n "$leak" ]; then
  echo "$step $who vazou:$leak" >> "$CALLS"
  exit 97
fi
echo "$step $who" >> "$CALLS"
eval "rc=\\\${RC_$step:-0}"
exit "$rc"
`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(
  rc: Partial<Record<'prepare' | 'migrate' | 'grants', number>> = {},
  block: string = householdsBlock(),
) {
  const dir = mkdtempSync(join(tmpdir(), 'finah-compose-migrate-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist', 'households.mjs'), '');
  writeFileSync(join(dir, 'bin', 'node'), FAKE_NODE);
  chmodSync(join(dir, 'bin', 'node'), 0o755);
  const calls = join(dir, 'calls');
  writeFileSync(calls, '');
  const r = spawnSync('sh', ['-ec', block], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      ADMIN_DATABASE_URL: 'admin://ficticio',
      PROVISIONER_DATABASE_URL: 'prov://ficticio',
      FINAH_APP_DB_PASSWORD: 'senha-ficticia-app',
      FINAH_PROVISIONER_DB_PASSWORD: 'senha-ficticia-prov',
      ...Object.fromEntries(Object.entries(rc).map(([k, v]) => [`RC_${k}`, String(v)])),
    },
  });
  return { status: r.status, calls: readFileSync(calls, 'utf8').trim().split('\n') };
}

describe('bloco das Famílias do serviço migrate (docker-compose.yml)', () => {
  it('roda prepare (superusuário) → migrate (provisioner) → grants (superusuário) e sai com 0', () => {
    expect(run()).toEqual({ status: 0, calls: ['prepare admin', 'migrate prov', 'grants admin'] });
  });

  it('Família que falha no migrate: o grants roda mesmo assim e o bloco sai com o código do migrate', () => {
    expect(run({ migrate: 1 })).toEqual({
      status: 1,
      calls: ['prepare admin', 'migrate prov', 'grants admin'],
    });
  });

  it('falha no prepare não pula o migrate nem o grants, e o bloco sai com erro', () => {
    expect(run({ prepare: 1 })).toEqual({
      status: 1,
      calls: ['prepare admin', 'migrate prov', 'grants admin'],
    });
  });

  it('imagem anterior sem o passo prepare (sai com 64): segue e sai com 0', () => {
    expect(run({ prepare: 64 })).toEqual({
      status: 0,
      calls: ['prepare admin', 'migrate prov', 'grants admin'],
    });
  });

  it('falha no grants faz o bloco sair com erro', () => {
    expect(run({ grants: 1 }).status).not.toBe(0);
  });

  it('cada subshell limpa as variáveis dos outros papéis: sem o unset, o passo falha e o bloco sai com erro', () => {
    const block = householdsBlock();
    for (const [step, unset] of [
      ['prepare', 'unset PROVISIONER_DATABASE_URL FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; '],
      ['migrate', 'unset ADMIN_DATABASE_URL FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; '],
      ['grants', 'unset PROVISIONER_DATABASE_URL FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; '],
    ] as const) {
      const line = block.split('\n').find((l) => l.includes(`node dist/households.mjs ${step})`));
      expect(line).toContain(unset);
      const mutated = block.replace(line!, line!.replace(unset, ''));
      const r = run({}, mutated);
      expect(r.status).not.toBe(0);
      expect(r.calls.find((c) => c.startsWith(`${step} `))).toMatch(/ vazou: /);
    }
  });
});

/** O `command` inteiro do serviço `migrate` (o texto do `- |`), com `$$` já trocado por `$`. */
function migrateCommand(): string {
  const lines = COMPOSE.split('\n');
  const service = lines.findIndex((l) => l === '  migrate:');
  const start = lines.findIndex((l, i) => i > service && l === '      - |');
  const end = lines.findIndex((l, i) => i > start && !l.startsWith('        '));
  expect(service).toBeGreaterThan(0);
  expect(start).toBeGreaterThan(service);
  expect(end).toBeGreaterThan(start);
  return lines
    .slice(start + 1, end)
    .map((l) => l.replace(/^ {8}/, ''))
    .join('\n')
    .replaceAll('$$', '$');
}

// `node dist/<script>.mjs [passo]`: grava `<script> <passo>` e sai com RC_<script>_<passo> (ou RC_<script>).
const FAKE_NODE_ALL = `#!/bin/sh
name="$(basename "$1" .mjs)"
step="\${2:-}"
echo "$name\${step:+ $step}" >> "$CALLS"
eval "rc=\\\${RC_\${name}_\${step:-run}:-0}"
exit "$rc"
`;

function runAll(rc: Record<string, number> = {}, command: string = migrateCommand()) {
  const dir = mkdtempSync(join(tmpdir(), 'finah-compose-migrate-all-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'dist'));
  for (const f of ['roles', 'migrate', 'central', 'households'])
    writeFileSync(join(dir, 'dist', `${f}.mjs`), '');
  writeFileSync(join(dir, 'bin', 'node'), FAKE_NODE_ALL);
  chmodSync(join(dir, 'bin', 'node'), 0o755);
  const calls = join(dir, 'calls');
  writeFileSync(calls, '');
  const r = spawnSync('sh', ['-ec', command], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      ADMIN_DATABASE_URL: 'admin://ficticio',
      PROVISIONER_DATABASE_URL: 'prov://ficticio',
      FINAH_APP_DB_PASSWORD: 'senha-ficticia-app',
      FINAH_PROVISIONER_DB_PASSWORD: 'senha-ficticia-prov',
      ...Object.fromEntries(Object.entries(rc).map(([k, v]) => [`RC_${k}`, String(v)])),
    },
  });
  return { status: r.status, calls: readFileSync(calls, 'utf8').trim().split('\n') };
}

describe('ordem do serviço migrate inteiro (docker-compose.yml, EDU-210)', () => {
  it('o compose roda o comando com sh -ec, como o runAll (sem -e, uma recusa não pararia nada)', () => {
    const lines = COMPOSE.split('\n');
    const service = lines.findIndex((l) => l === '  migrate:');
    const start = lines.findIndex((l, i) => i > service && l === '      - |');
    expect(lines.slice(start - 3, start)).toEqual(['    command:', '      - sh', '      - -ec']);
  });

  const ORDEM = [
    'roles',
    'central prepare',
    'central migrate',
    'central grants',
    'migrate',
    'roles',
    'households prepare',
    'households migrate',
    'households grants',
  ];

  it('papéis → central → drizzle/ da Família → papéis → Famílias, e sai com 0', () => {
    expect(runAll()).toEqual({ status: 0, calls: ORDEM });
  });

  it('central recusa no migrate (cópia das contas pendente): para antes de drizzle/ na Família', () => {
    expect(runAll({ central_migrate: 1 })).toEqual({
      status: 1,
      calls: ['roles', 'central prepare', 'central migrate'],
    });
  });

  it('falha no prepare ou no grants do central também para antes de drizzle/ na Família', () => {
    for (const step of ['prepare', 'grants']) {
      const r = runAll({ [`central_${step}`]: 1 });
      expect(r.status).toBe(1);
      expect(r.calls).not.toContain('migrate');
      expect(r.calls.at(-1)).toBe(`central ${step}`);
    }
  });

  it('mutação: com o central depois de drizzle/ (ordem antiga), a recusa chega tarde e o teste reprova', () => {
    const command = migrateCommand();
    const lines = command.split('\n');
    const cStart = lines.findIndex((l) => l === 'if [ -f dist/central.mjs ]; then');
    const cEnd = lines.findIndex((l, i) => i > cStart && l === 'fi');
    const central = lines.splice(cStart, cEnd - cStart + 1);
    const hh = lines.findIndex((l) => l === 'if [ -f dist/households.mjs ]; then');
    lines.splice(hh, 0, ...central);
    const old = lines.join('\n');
    expect(old).not.toBe(command);
    const r = runAll({ central_migrate: 1 }, old);
    expect(r.status).toBe(1);
    expect(r.calls).toContain('migrate');
    expect(r.calls).not.toEqual(['roles', 'central prepare', 'central migrate']);
  });
});
