// Regra das migrações em duas fases (CLAUDE.md, docs/GUIA.md): o que a versão anterior do app ainda usa
// só sai do banco numa publicação depois da que tirou o uso do código. Aqui só há texto: quem lê o git é
// scripts/check-migrations.ts. Caminhos são relativos à pasta drizzle/.

/** Arquivos da pasta drizzle/: caminho relativo → conteúdo. */
export type MigrationFiles = ReadonlyMap<string, string>;

export type Finding = { file: string; message: string };

/** Marca de aprovação, numa linha de comentário da migração nova: `-- destrutiva-aprovada: EDU-39`. */
export const APPROVAL_MARK = /^[ \t]*--[ \t]*destrutiva-aprovada:[ \t]*(EDU-\d+)\b/im;

const JOURNAL = 'meta/_journal.json';
const isSnapshot = (path: string) => /^meta\/\d+_snapshot\.json$/.test(path);
const isMigration = (path: string) => /^[^/]+\.sql$/.test(path);

// Uma só varredura, da esquerda para a direita: assim `--` dentro de um texto não vira comentário,
// e aspas dentro de um comentário não viram texto. Ordem: comentário de bloco, de linha, texto com
// escape (E'...'), texto, nome entre aspas.
const SQL_TOKENS = /\/\*[\s\S]*?\*\/|--[^\n]*|\b[Ee]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"/g;

/** Tira comentários e troca textos e nomes entre aspas, para um nome como "rename" não contar como comando. */
function stripSql(sql: string): string {
  return sql.replace(SQL_TOKENS, (t) =>
    t.startsWith('"') ? '"_"' : t.startsWith('/*') || t.startsWith('--') ? ' ' : "''",
  );
}

// DROP de outra coisa que não estas, dentro de ALTER TABLE, apaga coluna (a palavra COLUMN é opcional).
const ALTER_TABLE_SAFE_DROP = /^(?:CONSTRAINT|NOT NULL|DEFAULT|IDENTITY|EXPRESSION)\b/;

// Fim de comando: `;`, a borda de um corpo `$$ ... $$` (DO, função) e o começo de um bloco PL/pgSQL,
// para um DROP dentro de `DO $$ BEGIN ... END $$` ser olhado como comando próprio.
const STATEMENT_BREAK = /;|\$\w*\$|\b(?:BEGIN|THEN|ELSE|LOOP)\b/i;

/** Comandos que a versão anterior do app pode não aguentar. O texto da lista vai na mensagem do CI. */
export function forbiddenCommands(sql: string): string[] {
  const found = new Set<string>();
  const statements = stripSql(sql)
    .split(STATEMENT_BREAK)
    .map((s) => s.replace(/\s+/g, ' ').trim().toUpperCase())
    .filter(Boolean);
  for (const s of statements) {
    const drop = /^DROP (MATERIALIZED VIEW|[A-Z]+)\b/.exec(s);
    if (drop && drop[1] !== 'INDEX') found.add(`DROP ${drop[1]}`);
    if (s.startsWith('ALTER TABLE ')) {
      for (const rest of s.split(/\bDROP /).slice(1)) {
        if (!ALTER_TABLE_SAFE_DROP.test(rest)) found.add('DROP COLUMN');
      }
    }
    if (/\bRENAME\b/.test(s)) found.add('RENAME');
    if (/\bALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE\b/.test(s)) found.add('mudança de tipo de coluna');
    if (/\bSET NOT NULL\b/.test(s)) found.add('SET NOT NULL');
    if (/^TRUNCATE\b/.test(s)) found.add('TRUNCATE');
    if (/\bDELETE FROM\b/.test(s)) found.add('DELETE');
  }
  return [...found];
}

type JournalEntry = Record<string, unknown>;

function journalEntries(text: string): JournalEntry[] | null {
  try {
    const parsed = JSON.parse(text) as { entries?: unknown };
    return Array.isArray(parsed.entries) ? (parsed.entries as JournalEntry[]) : null;
  } catch {
    return null;
  }
}

/** Compara a pasta drizzle/ da base do PR com a do PR. Lista vazia = pode seguir. */
export function checkMigrations(base: MigrationFiles, head: MigrationFiles): Finding[] {
  const findings: Finding[] = [];

  // 1) o que já existe na base não muda: migração aplicada não se edita
  for (const [path, before] of base) {
    if (!isMigration(path) && !isSnapshot(path)) continue;
    const after = head.get(path);
    if (after === undefined) {
      findings.push({ file: path, message: 'migração que já existe na base foi apagada' });
    } else if (after !== before) {
      findings.push({ file: path, message: 'migração que já existe na base foi editada' });
    }
  }

  // 2) o diário só cresce no fim
  const baseJournal = base.get(JOURNAL);
  if (baseJournal !== undefined) {
    const headJournal = head.get(JOURNAL);
    const before = journalEntries(baseJournal);
    const after = headJournal === undefined ? null : journalEntries(headJournal);
    const keepsPrefix =
      before !== null &&
      after !== null &&
      after.length >= before.length &&
      before.every((entry, i) => JSON.stringify(entry) === JSON.stringify(after[i]));
    if (!keepsPrefix) {
      findings.push({ file: JOURNAL, message: 'entradas que já existem no diário das migrações mudaram' });
    }
  }

  // 3) migração nova: comando que quebra a versão anterior só com a marca de aprovação
  for (const [path, sql] of head) {
    if (!isMigration(path) || base.has(path)) continue;
    const commands = forbiddenCommands(sql);
    if (commands.length === 0 || APPROVAL_MARK.test(sql)) continue;
    findings.push({
      file: path,
      message:
        `tem ${commands.join(', ')}. Apagar ou mudar do banco vai numa publicação depois da que tirou o uso do código; ` +
        'com essa publicação já em produção, ponha na migração a linha "-- destrutiva-aprovada: EDU-<número>"',
    });
  }

  return findings;
}
