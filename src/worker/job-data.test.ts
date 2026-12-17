import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { jobData } from './job-data';

const ID = '00000000-0000-4000-8000-00000000000a';

describe('conteúdo dos jobs no central: só ids (EDU-85, H1)', () => {
  it('aceita nulo e ids em UUID', () => {
    expect(jobData(null)).toBeNull();
    expect(jobData({ householdId: ID })).toEqual({ householdId: ID });
    expect(jobData({ householdId: ID, templateId: ID })).toEqual({ householdId: ID, templateId: ID });
  });

  it.each([
    [{ householdId: ID, amountCents: '12345' }],
    [{ householdId: ID, description: 'Mercado' }],
    [{ householdId: ID, dbName: 'hh_aaaaaaaaaaaa' }],
    [{ householdId: 'hh_aaaaaaaaaaaa' }],
    [{ householdId: 'Mercado Fictício R$ 10,00' }],
    [{ householdId: 123 as unknown as string }],
    [{ householdId: ID, nested: { a: 1 } as unknown as string }],
    [[ID] as unknown as Record<string, string>],
    ['texto' as unknown as Record<string, string>],
  ])('recusa %j', (data) => {
    expect(() => jobData(data)).toThrow('só ids');
  });

  it('todo send/schedule/insert do worker passa por jobData', () => {
    const dir = 'src/worker';
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    let calls = 0;
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      for (const m of src.matchAll(
        /\bboss\.(send|schedule|insert|sendAfter|sendThrottled|sendDebounced)\(([^;]*)/g,
      )) {
        calls++;
        expect(m[2], `${f}: ${m[0]}`).toContain('jobData(');
      }
    }
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});
