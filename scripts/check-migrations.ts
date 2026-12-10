// pnpm check:migrations [base]: compara a pasta drizzle/ de agora com a da base do PR (padrão: origin/dev).
// A comparação é com o ponto em que a branch saiu da base (`git merge-base`): rodando local com a branch atrás da
// dev, migração nova da dev não aparece como apagada. No CI a base é `HEAD^1` do commit de merge, que já é esse ponto.
// A regra fica em scripts/migration-guard.ts. O CI roda isto em todo PR (.github/workflows/ci.yml).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkMigrations, type MigrationFiles } from './migration-guard';

const DIR = 'drizzle';
const base = process.argv[2] ?? 'origin/dev';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function baseFiles(ref: string): MigrationFiles {
  try {
    git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  } catch {
    console.error(
      `Base "${ref}" não encontrada. Rode "git fetch origin" ou passe outra base: pnpm check:migrations <ref>`,
    );
    process.exit(2);
  }
  let fork: string;
  try {
    fork = git('merge-base', 'HEAD', ref).trim();
  } catch {
    console.error(
      `Não deu para achar o ponto em que a branch saiu de "${ref}" (git merge-base). ` +
        'Com histórico raso, rode "git fetch --unshallow origin" (ou aumente o fetch-depth) e tente de novo.',
    );
    process.exit(2);
  }
  const files = new Map<string, string>();
  for (const path of git('ls-tree', '-r', '--name-only', fork, '--', `${DIR}/`).split('\n').filter(Boolean)) {
    files.set(relative(DIR, path), git('show', `${fork}:${path}`));
  }
  return files;
}

function headFiles(): MigrationFiles {
  const files = new Map<string, string>();
  for (const entry of readdirSync(DIR, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(DIR, path), readFileSync(path, 'utf8'));
  }
  return files;
}

const findings = checkMigrations(baseFiles(base), headFiles());
if (findings.length === 0) {
  console.log(`Migrações ok em relação a ${base}.`);
} else {
  console.error(`Migrações em duas fases (CLAUDE.md, docs/GUIA.md), em relação a ${base}:`);
  for (const f of findings) console.error(`- ${DIR}/${f.file}: ${f.message}`);
  process.exit(1);
}
