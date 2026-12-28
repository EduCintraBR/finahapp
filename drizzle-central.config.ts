import { defineConfig } from 'drizzle-kit';

// Banco central `finah_central` (EDU-80): esquema e migrações próprios, separados do banco da Família.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/central-schema.ts',
  out: './drizzle-central',
  dbCredentials: { url: process.env.CENTRAL_DATABASE_URL ?? '' },
  strict: true,
});
