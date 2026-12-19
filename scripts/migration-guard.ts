// Regra das migrações em duas fases (CLAUDE.md, docs/GUIA.md): o que a versão anterior do app ainda usa
// só sai do banco numa publicação depois da que tirou o uso do código. Aqui só há texto: quem lê o git é
// scripts/check-migrations.ts. Caminhos são relativos à pasta drizzle/.

/** Arquivos da pasta drizzle/: caminho relativo → conteúdo. */
export type MigrationFiles = ReadonlyMap<string, string>;

export type Finding = { file: string; message: string };

/** Marca de aprovação, numa linha de comentário da migração nova: `-- destrutiva-aprovada: EDU-39`. */
export const APPROVAL_MARK = /^[ \t]*--[ \t]*destrutiva-aprovada:[ \t]*(EDU-\d+)\b/im;

/**
 * Lista fechada de migrações revisadas pela Cibersecurity autorizadas a usar comandos de permissão
 * (`GRANT ... TO PUBLIC`, `GRANT` de papel, identificador Unicode `U&`, `SECURITY DEFINER`,
 * `ALTER/CREATE ROLE`, `EXECUTE` dinâmico), no formato `<pasta>/<arquivo>.sql` (E6).
 * Só entra aqui com revisão explícita da Cibersecurity; `-- destrutiva-aprovada` não libera.
 */
export const SECURITY_REVIEWED_MIGRATIONS: ReadonlySet<string> = new Set();

const JOURNAL = 'meta/_journal.json';
const isSnapshot = (path: string) => /^meta\/\d+_snapshot\.json$/.test(path);
const isMigration = (path: string) => /^[^/]+\.sql$/.test(path);

// O Postgres lê o nome `"public"` entre aspas como o PUBLIC de um GRANT.
const QUOTED_PUBLIC = /^"public"$/i;

// Abertura de texto com cifrão (`$$`, `$tag$`). `$1` é parâmetro, não abre texto.
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$/y;
// Caractere que continua um nome: `a$b$` é um nome só, não abre texto com cifrão.
const IDENT_CHAR = /[\w$\u0080-\uFFFF]/;

// Marca, na saída do stripSql, de um texto sem E que a barra invertida faria terminar em outro ponto
// (fora de texto não sobra aspa).
const BACKSLASH_MARK = "'\\'";

/** Fim (exclusivo) de um texto ou nome entre `quote` a partir de `start`; sem fechamento, vai até o fim. */
function quotedEnd(sql: string, start: number, quote: string, backslashEscapes = false): number {
  let j = start + 1;
  while (j < sql.length) {
    const ch = sql[j];
    if (backslashEscapes && ch === '\\') j += 2;
    else if (ch === quote) {
      if (sql[j + 1] !== quote) return j + 1;
      j += 2;
    } else j++;
  }
  return sql.length;
}

/**
 * Tira comentários e troca textos e nomes entre aspas, para um nome como "rename" não contar como comando.
 * Com `quotedPublic`, o nome `"public"` vira `PUBLIC` (conferência de permissão).
 *
 * Uma só varredura, da esquerda para a direita, lendo como o Postgres: `--` dentro de um texto não vira
 * comentário, aspas dentro de um comentário não viram texto, comentário de bloco aninha (`/* /* *\/ *\/`)
 * e texto com cifrão termina só no mesmo cifrão. O conteúdo do texto com cifrão (corpo de `DO`/função)
 * continua lido, com as bordas `$tag$` mantidas para o corte de comandos.
 */
function stripSql(sql: string, quotedPublic = false): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      // O Postgres termina o comentário de linha em `\n` ou em `\r`.
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
      out += ' ';
    } else if (ch === "'") {
      // E'...' aceita barra invertida como escape.
      const escapes = /[Ee]/.test(sql[i - 1] ?? '') && !IDENT_CHAR.test(sql[i - 2] ?? '');
      const end = quotedEnd(sql, i, "'", escapes);
      // Sem o E, a barra invertida só é letra comum com `standard_conforming_strings = on`. Se ela muda onde o
      // texto termina, as duas leituras divergem: marca com `'\'` e a conferência reprova.
      const diverges = !escapes && quotedEnd(sql, i, "'", true) !== end;
      out += diverges ? BACKSLASH_MARK : "''";
      i = end;
    } else if (ch === '"') {
      const end = quotedEnd(sql, i, '"');
      out += quotedPublic && QUOTED_PUBLIC.test(sql.slice(i, end)) ? 'PUBLIC' : '"_"';
      i = end;
    } else if (ch === '$' && !IDENT_CHAR.test(sql[i - 1] ?? '')) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag === undefined) {
        out += ch;
        i++;
        continue;
      }
      const bodyStart = i + tag.length;
      const close = sql.indexOf(tag, bodyStart);
      const bodyEnd = close === -1 ? sql.length : close;
      out += tag + stripSql(sql.slice(bodyStart, bodyEnd), quotedPublic) + tag;
      i = close === -1 ? sql.length : close + tag.length;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

// DROP de outra coisa que não estas, dentro de ALTER TABLE, apaga coluna (a palavra COLUMN é opcional).
const ALTER_TABLE_SAFE_DROP = /^(?:CONSTRAINT|NOT NULL|DEFAULT|IDENTITY|EXPRESSION)\b/;

// Fim de comando: `;`, a borda de um corpo `$$ ... $$` (DO, função) e o começo de um bloco PL/pgSQL,
// para um DROP dentro de `DO $$ BEGIN ... END $$` ser olhado como comando próprio.
const STATEMENT_BREAK = /;|\$\w*\$|\b(?:BEGIN|THEN|ELSE|LOOP)\b/i;
// Corte só por `;` e pela borda de `$$`: um `CASE WHEN ... THEN` no meio de um ALTER TABLE não parte o comando.
const BODY_BREAK = /;|\$\w*\$/;

export const NOT_NULL_WITHOUT_DEFAULT = 'ADD COLUMN NOT NULL sem DEFAULT';

export const PLAIN_BACKSLASH = 'barra invertida em texto sem E';
export const QUOTED_BODY = 'corpo de DO ou função sem $$';

// Corpo em texto entre aspas (`DO '...'`, `AS '...'`): o stripSql não lê o que roda dentro dele. Fora de texto
// não sobra aspa, então a aspa depois de `DO` ou do `AS` da função é o corpo.
const QUOTED_BODY_STATEMENT = /^(?:DO\b.*'|CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)\b.*\bAS (?:E|U&)?')/;

/** Achados de leitura que valem nas duas conferências: o texto pode ser lido de outro jeito pelo banco. */
function readingFindings(s: string, found: Set<string>): void {
  if (s.includes(BACKSLASH_MARK)) found.add(PLAIN_BACKSLASH);
  if (QUOTED_BODY_STATEMENT.test(s)) found.add(QUOTED_BODY);
}

const statementsOf = (sql: string, split: RegExp, quotedPublic = false) =>
  stripSql(sql, quotedPublic)
    .split(split)
    .map((s) => s.replace(/\s+/g, ' ').trim().toUpperCase())
    .filter(Boolean);

/**
 * Partes de um comando separadas pelas vírgulas de fora dos parênteses. O que está entre parênteses
 * fica na parte: `DEFAULT (0)` guarda o `(0)` e `numeric(10, 2)` não parte a coluna.
 */
function topLevelParts(s: string): string[] {
  const parts = [''];
  let depth = 0;
  for (const ch of s) {
    if (depth === 0 && ch === ',') {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] += ch;
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
  }
  return parts.map((p) => p.trim());
}

// ADD de coluna (a palavra COLUMN é opcional); ADD de restrição não conta.
const ADD_COLUMN =
  /^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(?!(?:CONSTRAINT|PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|EXCLUDE)\b)(\S.*)$/;
// Coluna que o próprio banco preenche: serial, identidade ou coluna gerada.
const FILLED_BY_DB = /^\S+ (?:SMALL|BIG)?SERIAL[248]?\b|\bGENERATED\b/;

/** Achados de um ALTER TABLE: DROP de coluna e coluna nova obrigatória que a versão anterior não preenche. */
function alterTableFindings(s: string, found: Set<string>): void {
  if (!s.startsWith('ALTER TABLE ')) return;
  for (const rest of s.split(/\bDROP /).slice(1)) {
    if (!ALTER_TABLE_SAFE_DROP.test(rest)) found.add('DROP COLUMN');
  }
  const actions = /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?\S+ (.*)$/.exec(s);
  if (!actions) return;
  for (const part of topLevelParts(actions[1]!)) {
    const column = ADD_COLUMN.exec(part)?.[1];
    if (!column || FILLED_BY_DB.test(column)) continue;
    // PRIMARY KEY também obriga valor; o IS NOT NULL de um CHECK não obriga.
    const required = /\bNOT NULL\b|\bPRIMARY KEY\b/.test(column.replace(/\bIS NOT NULL\b/g, ''));
    // O valor padrão pode vir entre parênteses, `DEFAULT (0)`; `DEFAULT (NULL::text)` não é valor, nem o `SET DEFAULT`
    // da chave estrangeira (`ON DELETE SET DEFAULT`).
    const hasDefault = /\bDEFAULT ?(?![(\s]*NULL\b)[^\s)]/.test(
      column.replace(/\bON (?:DELETE|UPDATE) SET DEFAULT\b/g, ''),
    );
    if (required && !hasDefault) found.add(NOT_NULL_WITHOUT_DEFAULT);
  }
}

/** Comandos que a versão anterior do app pode não aguentar. O texto da lista vai na mensagem do CI. */
export function forbiddenCommands(sql: string): string[] {
  const found = new Set<string>();
  // 2ª leitura com corte só por `;` e `$$`: pega o ALTER TABLE que o corte em THEN/ELSE partiria ao meio.
  for (const s of statementsOf(sql, BODY_BREAK)) {
    alterTableFindings(s, found);
    readingFindings(s, found);
  }
  for (const s of statementsOf(sql, STATEMENT_BREAK)) {
    const drop = /^DROP (MATERIALIZED VIEW|[A-Z]+)\b/.exec(s);
    if (drop && drop[1] !== 'INDEX') found.add(`DROP ${drop[1]}`);
    alterTableFindings(s, found);
    if (/\bRENAME\b/.test(s)) found.add('RENAME');
    if (/\bALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE\b/.test(s)) found.add('mudança de tipo de coluna');
    if (/\bSET NOT NULL\b/.test(s)) found.add('SET NOT NULL');
    if (/^TRUNCATE\b/.test(s)) found.add('TRUNCATE');
    readingFindings(s, found);
    if (/\bDELETE FROM\b/.test(s)) found.add('DELETE');
  }
  return [...found];
}

export const ROLE_GRANT = 'GRANT de papel (sem ON)';
export const DYNAMIC_EXECUTE = 'EXECUTE dinâmico';
export const UNICODE_IDENTIFIER = 'identificador Unicode U&';

// EXECUTE de SQL montado em texto (DO, função). `EXECUTE FUNCTION/PROCEDURE` de gatilho e o privilégio
// `EXECUTE ON` de GRANT/REVOKE não contam.
const EXECUTE_DYNAMIC = /\bEXECUTE\b(?! (?:FUNCTION|PROCEDURE|ON)\b)/;

/** Comandos que abrem permissão ou mexem em papéis (E6): proibidos fora de `SECURITY_REVIEWED_MIGRATIONS`. */
export function forbiddenPrivilegeCommands(sql: string): string[] {
  const found = new Set<string>();
  for (const split of [BODY_BREAK, STATEMENT_BREAK]) {
    for (const s of statementsOf(sql, split, true)) {
      // O stripSql preserva o prefixo U& e troca o nome entre aspas por "_" (ou PUBLIC). Reprovar toda essa forma,
      // inclusive com UESCAPE, evita depender de uma decodificação própria igual à do Postgres.
      if (/\bU&(?:"|PUBLIC\b)/.test(s)) found.add(UNICODE_IDENTIFIER);
      readingFindings(s, found);
      if (/\bGRANT\b[\s\S]*?\bTO\b[\s\S]*?\bPUBLIC\b/.test(s)) found.add('GRANT ... TO PUBLIC');
      // GRANT sem ON antes do TO dá a outro papel a filiação (e os privilégios) de um papel.
      if (/\bGRANT\b(?:(?!\bON\b)[\s\S])*?\bTO\b/.test(s)) found.add(ROLE_GRANT);
      // O texto de um EXECUTE dinâmico some no stripSql: o comando dentro dele não seria lido.
      if (split === STATEMENT_BREAK && EXECUTE_DYNAMIC.test(s)) {
        found.add(DYNAMIC_EXECUTE);
      }
      if (/\bSECURITY\s+DEFINER\b/.test(s)) found.add('SECURITY DEFINER');
      if (/\bALTER\s+(?:ROLE|USER|GROUP)\b/.test(s)) found.add('ALTER ROLE');
      if (/\bCREATE\s+(?:ROLE|USER|GROUP)\b/.test(s)) found.add('CREATE ROLE');
    }
  }
  return [...found];
}

export interface CheckMigrationsOptions {
  /** Nome da pasta (`drizzle` ou `drizzle-central`), usado para casar a lista `securityAllowlist`. */
  dir?: string;
  /** Lista de exceções revisadas pela Cibersecurity (padrão: `SECURITY_REVIEWED_MIGRATIONS`). */
  securityAllowlist?: ReadonlySet<string>;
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
export function checkMigrations(
  base: MigrationFiles,
  head: MigrationFiles,
  options: CheckMigrationsOptions = {},
): Finding[] {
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
        'com essa publicação já em produção, ponha na migração a linha "-- destrutiva-aprovada: EDU-<número>"' +
        (commands.includes(NOT_NULL_WITHOUT_DEFAULT)
          ? '. Coluna nova NOT NULL: a versão anterior não preenche a coluna; ponha um DEFAULT ou crie a coluna aceitando NULL'
          : ''),
    });
  }

  // 4) segurança (E6): abertura de permissão falha em qualquer migração fora da lista revisada pela Cibersecurity
  const allowlist = options.securityAllowlist ?? SECURITY_REVIEWED_MIGRATIONS;
  for (const [path, sql] of head) {
    if (!isMigration(path)) continue;
    const key = options.dir ? `${options.dir}/${path}` : path;
    if (allowlist.has(key) || allowlist.has(path)) continue;
    const privs = forbiddenPrivilegeCommands(sql);
    if (privs.length === 0) continue;
    findings.push({
      file: path,
      message:
        `abre permissão (${privs.join(', ')}). Migrações não podem conceder privilégios a PUBLIC, ` +
        'conceder um papel a outro, usar identificadores Unicode U&, SECURITY DEFINER, criar/alterar papéis, ' +
        'rodar EXECUTE dinâmico, usar barra invertida em texto sem E nem corpo de DO/função entre aspas sem revisão da Cibersecurity (SECURITY_REVIEWED_MIGRATIONS).',
    });
  }

  return findings;
}
