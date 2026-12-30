/** Leitor mínimo de CSV: devolve o texto de cada célula, como a planilha o recebe. */
export function readCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  for (const m of csv.replace(/^\uFEFF/, '').matchAll(/"((?:[^"]|"")*)"(;|\r\n)/g)) {
    row.push(m[1]!.replaceAll('""', '"'));
    if (m[2] === '\r\n') {
      rows.push(row);
      row = [];
    }
  }
  return rows;
}
