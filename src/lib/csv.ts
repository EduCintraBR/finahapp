import { centsToDecimalString, type Cents } from '@/domain/money';
import { formatDateBR, type ISODate } from '@/domain/dates';

/** Texto vai como `string` (sempre protegido); número, dinheiro e data vão no tipo próprio. `null` é célula vazia. */
export type CsvCell = string | number | null | { cents: Cents } | { date: ISODate };

const BOM = '\uFEFF';

/**
 * Planilha lê como fórmula o texto que começa com `=`, `+`, `-` ou `@` (inclusive os de largura cheia, ou depois de
 * espaço e de caractere invisível), tabulação ou quebra de linha. Descrição vem de importação e de texto livre: um
 * apóstrofo na frente a mantém como texto.
 */
const FORMULA = /^(?:[\t\r\n]|[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠])/u;
const safeText = (s: string) => (FORMULA.test(s) ? `'${s}` : s);

function cellText(cell: CsvCell): string {
  if (cell === null) return '';
  if (typeof cell === 'string') return safeText(cell);
  if (typeof cell === 'number') return String(cell);
  if ('cents' in cell) return centsToDecimalString(cell.cents).replace('.', ',');
  return formatDateBR(cell.date);
}

const line = (cells: readonly CsvCell[]) =>
  cells.map((c) => `"${cellText(c).replaceAll('"', '""')}"`).join(';');

/** CSV para planilha em português: UTF-8 com BOM, `;`, vírgula decimal, dd/mm/aaaa, aspas em toda célula e CRLF. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return BOM + [header, ...rows].map((r) => `${line(r)}\r\n`).join('');
}
