import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EXPECTED_SCHEMA_VERSION,
  householdNeedsMaintenance,
  readSchemaVersion,
  schemaVersionOf,
} from './schema-version';

describe('versão do esquema por Família (EDU-86)', () => {
  it('a versão esperada pelo app é a última migração de drizzle/, a mesma que o migrate grava', () => {
    const lastSql = readdirSync('drizzle')
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .at(-1);
    expect(`${EXPECTED_SCHEMA_VERSION}.sql`).toBe(lastSql);
    expect(readSchemaVersion('drizzle')).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it('pasta sem migração é erro', () => {
    expect(() => schemaVersionOf({ entries: [] })).toThrow('sem nenhuma migração');
  });

  it('só a Família com versão diferente (ou nula) fica em manutenção', () => {
    expect(householdNeedsMaintenance({ schemaVersion: EXPECTED_SCHEMA_VERSION })).toBe(false);
    expect(householdNeedsMaintenance({ schemaVersion: '0000_velha' })).toBe(true);
    expect(householdNeedsMaintenance({ schemaVersion: null })).toBe(true);
    expect(householdNeedsMaintenance({ schemaVersion: '9999_futura' }, '0012_x')).toBe(true);
  });
});
