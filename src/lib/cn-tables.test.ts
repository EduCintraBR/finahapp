import { build } from 'cn/build';
import { describe, expect, it } from 'vitest';
import { CN_BUILD_OPTIONS } from './cn-build';

describe('tabelas do cn (withCn)', () => {
  it('o cn-tables.ts versionado está em dia com as classes do src e o @theme do globals.css', async () => {
    // Se falhar, o build acabou de reescrever src/lib/cn-tables.ts: confira e versione o arquivo.
    const r = await build(CN_BUILD_OPTIONS);
    expect(r.warnings).toEqual([]);
    expect(r.changed).toBe(false);
  }, 30_000);
});
