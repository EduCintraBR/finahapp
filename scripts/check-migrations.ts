// pnpm check:migrations [base]: compara as pastas drizzle/ e drizzle-central/ de agora com a da base do PR (padrão: origin/dev).
// A comparação é com o ponto em que a branch saiu da base (`git merge-base`): rodando local com a branch atrás da
// dev, migração nova da dev não aparece como apagada. No CI a base é `HEAD^1` do commit de merge, que já é esse ponto.
// A regra fica em scripts/migration-guard.ts. O CI roda isto em todo PR (.github/workflows/ci.yml).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkMigrations, type MigrationFiles } from './migration-guard';

// Família e banco central (EDU-80): a mesma regra das duas fases vale para as duas pastas.
const DIRS = ['drizzle', 'drizzle-central'];
const base = process.argv[2] ?? 'origin/dev';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function baseFiles(ref: string, dir: string): MigrationFiles {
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
  for (const path of git('ls-tree', '-r', '--name-only', fork, '--', `${dir}/`).split('\n').filter(Boolean)) {
    files.set(relative(dir, path), git('show', `${fork}:${path}`));
  }
  return files;
}

function headFiles(dir: string): MigrationFiles {
  const files = new Map<string, string>();
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path), readFileSync(path, 'utf8'));
  }
  return files;
}

const findings = DIRS.flatMap((dir) =>
  checkMigrations(baseFiles(base, dir), headFiles(dir), { dir }).map((f) => ({ ...f, dir })),
);
if (findings.length === 0) {
  console.log(`Migrações ok em relação a ${base}.`);
} else {
  console.error(`Migrações em duas fases (CLAUDE.md, docs/GUIA.md), em relação a ${base}:`);
  for (const f of findings) console.error(`- ${f.dir}/${f.file}: ${f.message}`);
  process.exit(1);
}
