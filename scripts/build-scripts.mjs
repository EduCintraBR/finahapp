/**
 * Empacota os entrypoints que rodam fora do Next (worker, migrate, seed, cópia das contas, convite, roles, central, households) em dist/*.mjs,
 * com todas as dependências embutidas (e `semear-duas`, só do smoke do Compose). Assim a imagem de produção só precisa do
 * output standalone do Next + estes arquivos.
 */
import { build } from 'esbuild';

await build({
  entryPoints: {
    worker: 'src/worker/index.ts',
    provisioner: 'src/provisioner/index.ts',
    convite: 'src/provisioner/convite.ts',
    migrate: 'src/db/migrate.ts',
    seed: 'src/db/seed.ts',
    'backfill-central': 'src/db/backfill-central.ts',
    roles: 'src/db/roles.ts',
    central: 'src/db/central-setup.ts',
    households: 'src/db/household-migrate.ts',
    // Só para o smoke (EDU-91): como o seed, fica fora da imagem de produção (ver `Dockerfile`).
    'semear-duas': 'scripts/smoke/semear-duas.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  // Dependências CJS empacotadas em ESM ainda chamam require() de módulos do Node.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  external: ['pg-native'],
  logLevel: 'info',
});
