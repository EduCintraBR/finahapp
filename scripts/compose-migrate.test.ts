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
const FAKE_NODE = `#!/bin/sh
step="$2"
case "$DATABASE_URL" in admin*) who=admin ;; prov*) who=prov ;; *) who=outro ;; esac
echo "$step $who" >> "$CALLS"
eval "rc=\\\${RC_$step:-0}"
exit "$rc"
`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(rc: Partial<Record<'prepare' | 'migrate' | 'grants', number>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'finah-compose-migrate-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist', 'households.mjs'), '');
  writeFileSync(join(dir, 'bin', 'node'), FAKE_NODE);
  chmodSync(join(dir, 'bin', 'node'), 0o755);
  const calls = join(dir, 'calls');
  writeFileSync(calls, '');
  const r = spawnSync('sh', ['-ec', householdsBlock()], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      ADMIN_DATABASE_URL: 'admin://ficticio',
      PROVISIONER_DATABASE_URL: 'prov://ficticio',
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
});
