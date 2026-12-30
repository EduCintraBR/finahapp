import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readCsv } from '../../tests/read-csv';
import { toCsv } from './csv';

const one = (cell: Parameters<typeof toCsv>[1][number][number]) => toCsv(['x'], [[cell]]).split('\r\n')[1];

describe('toCsv', () => {
  it('começa com a marca de UTF-8 e usa ";", aspas em toda célula e CRLF', () => {
    expect(toCsv(['Data', 'Valor'], [[{ date: '2026-12-05' }, { cents: 123456 }]])).toBe(
      '\uFEFF"Data";"Valor"\r\n"05/12/2026";"1234,56"\r\n',
    );
  });

  it('mantém acento, ponto e vírgula, aspas e quebra de linha dentro da célula', () => {
    expect(one('Pão; café')).toBe('"Pão; café"');
    expect(one('TV 50" nova')).toBe('"TV 50"" nova"');
    expect(readCsv(toCsv(['x'], [['uma\nduas']]))).toEqual([['x'], ['uma\nduas']]);
  });

  it.each([
    '=1+1',
    '+1',
    '-1',
    '@SUM(A1)',
    '\t=1',
    '\r=1',
    '\n=1',
    ' =1',
    '\u00a0=1',
    '＝1',
    '\u200b=1',
    '\u200e+1',
    '\u202a-1',
    '\ufeff@SUM(A1)',
    '\u00ad=1',
    '\u0000=1',
    '\u001f=1',
    ' \u200b\u0000 ＝1',
    '=HYPERLINK("x";"y")',
  ])('texto que viraria fórmula ganha apóstrofo: %j', (text) => {
    expect(readCsv(toCsv(['x'], [[text]]))[1]).toEqual([`'${text}`]);
  });

  it('a proteção vale também para o cabeçalho e não mexe em texto comum', () => {
    expect(toCsv(['=a'], [])).toBe('\uFEFF"\'=a"\r\n');
    expect(one('Conta - luz')).toBe('"Conta - luz"');
    expect(one('\u200bLuz - casa')).toBe('"\u200bLuz - casa"');
  });

  it('dinheiro sai com vírgula, sem milhar, e o negativo não ganha apóstrofo', () => {
    expect(one({ cents: -5 })).toBe('"-0,05"');
    expect(one({ cents: 0 })).toBe('"0,00"');
    expect(one({ cents: -123456789 })).toBe('"-1234567,89"');
  });

  it('nulo é célula vazia; número sai como está', () => {
    expect(one(null)).toBe('""');
    expect(one(35)).toBe('"35"');
  });

  it('a soma dos valores do arquivo é a soma dos centavos', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -1e11, max: 1e11 })), (values) => {
        const cells = readCsv(
          toCsv(
            ['v'],
            values.map((cents) => [{ cents }]),
          ),
        ).slice(1);
        expect(cells).toHaveLength(values.length);
        const sum = cells.reduce((s, [v]) => s + Number(v!.replace(',', '')), 0);
        expect(sum).toBe(values.reduce((s, v) => s + v, 0));
      }),
    );
  });

  it('qualquer texto volta igual, e nenhum começa como fórmula', () => {
    const start = fc.string({
      unit: fc.constantFrom(' ', '\t', '\u200b', '\u202e', '\ufeff', '\u0000', '=', '-', 'a'),
    });
    const cell = fc.tuple(start, fc.string({ unit: 'grapheme' })).map((parts) => parts.join(''));
    fc.assert(
      fc.property(fc.array(cell, { minLength: 1, maxLength: 5 }), (texts) => {
        const [, row] = readCsv(toCsv(['x'], [texts]));
        expect(row!.map((t, i) => (t === `'${texts[i]}` ? texts[i] : t))).toEqual(texts);
        for (const t of row!) expect(t).not.toMatch(/^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]/u);
      }),
    );
  });
});
