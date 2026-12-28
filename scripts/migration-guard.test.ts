import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkMigrations,
  DYNAMIC_EXECUTE,
  forbiddenCommands,
  forbiddenPrivilegeCommands,
  type MigrationFiles,
  NOT_NULL_WITHOUT_DEFAULT,
  PLAIN_BACKSLASH,
  QUOTED_BODY,
  ROLE_GRANT,
  UNICODE_IDENTIFIER,
} from './migration-guard';

const journal = (...tags: string[]) =>
  JSON.stringify({
    version: '7',
    dialect: 'postgresql',
    entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1_000 + idx, tag, breakpoints: true })),
  });

const BASE: MigrationFiles = new Map([
  ['0000_init.sql', 'CREATE TABLE "a" ("id" uuid PRIMARY KEY);'],
  ['meta/0000_snapshot.json', '{"id":"s0"}'],
  ['meta/_journal.json', journal('0000_init')],
]);

/** A base mais uma migração nova, como um PR que rodou `pnpm db:generate`. */
const withNew = (sql: string): MigrationFiles =>
  new Map([
    ...BASE,
    ['0001_new.sql', sql],
    ['meta/0001_snapshot.json', '{"id":"s1"}'],
    ['meta/_journal.json', journal('0000_init', '0001_new')],
  ]);

const messages = (head: MigrationFiles) => checkMigrations(BASE, head).map((f) => `${f.file}: ${f.message}`);

describe('migração nova com comando que a versão anterior não aguenta', () => {
  it.each([
    ['DROP TABLE', 'DROP TABLE "bot_messages" CASCADE;'],
    ['DROP COLUMN', 'ALTER TABLE "credit_cards" DROP COLUMN "bot_aliases";'],
    ['DROP COLUMN', 'ALTER TABLE "users" DROP "telegram_user_id";'],
    ['DROP TYPE', 'DROP TYPE "public"."bot_message_status";'],
    ['RENAME', 'ALTER TABLE "invoices" RENAME COLUMN "due_date" TO "due_on";'],
    ['RENAME', 'ALTER TABLE "invoices" RENAME TO "bills";'],
    ['mudança de tipo de coluna', 'ALTER TABLE "invoices" ALTER COLUMN "closing_day" SET DATA TYPE bigint;'],
    ['mudança de tipo de coluna', 'ALTER TABLE "invoices" ALTER "closing_day" TYPE bigint;'],
    ['SET NOT NULL', 'ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL;'],
    ['TRUNCATE', 'TRUNCATE "audit_log";'],
    ['DELETE', 'DELETE FROM "categories" WHERE "archived_at" IS NOT NULL;'],
    // vários DROP no mesmo ALTER TABLE: olha todos, não só o 1º
    ['DROP COLUMN', 'ALTER TABLE "users" DROP CONSTRAINT "c", DROP COLUMN "name";'],
    [
      'DROP COLUMN',
      'ALTER TABLE "users" ALTER COLUMN "n" DROP NOT NULL, ALTER COLUMN "n" DROP DEFAULT, DROP "name";',
    ],
    // dentro de um bloco DO
    ['DROP TABLE', 'DO $$ BEGIN DROP TABLE "b"; END $$;'],
    ['DROP COLUMN', 'DO $$ BEGIN IF true THEN ALTER TABLE "a" DROP COLUMN "x"; END IF; END $$;'],
    ['TRUNCATE', 'DO $x$ BEGIN TRUNCATE "a"; END $x$;'],
    // `--`, `/*` ou aspas dentro de um texto não escondem o comando seguinte
    ['DROP TABLE', 'UPDATE "a" SET "n" = \'--\';\nDROP TABLE "b";'],
    ['DROP TABLE', 'UPDATE "a" SET "n" = \'/*\';\nDROP TABLE "b"; -- */'],
    ['DROP TABLE', 'UPDATE "a" SET "n" = E\'\\\'--\';\nDROP TABLE "b";'],
    ['DROP TABLE', 'UPDATE "a" SET "n" = \'a"b\';\nDROP TABLE "b"; -- "'],
    // aspa solta dentro de texto com cifrão ou de comentário de bloco aninhado não esconde o comando seguinte
    ['DROP TABLE', 'SELECT $x$\'$x$; DROP TABLE "t2"; -- \''],
    ['DROP TABLE', 'DO $$ BEGIN PERFORM $q$\'$q$; END $$; DROP TABLE "t2"; -- \''],
    ['DROP TABLE', '/* /* */ \' */ DROP TABLE "t2"; -- \''],
    // comentário de linha termina em \r; nome com cifrão não abre texto com cifrão
    ['DROP TABLE', '-- x\rDROP TABLE "t2";'],
    ['DROP TABLE', 'SELECT a$b$ FROM "t"; SELECT \'$b$\'; DROP TABLE "t2"; -- \''],
    // CASE ... THEN dentro de um CHECK não esconde o DROP COLUMN seguinte no mesmo ALTER TABLE
    [
      'DROP COLUMN',
      'ALTER TABLE "a" ADD CONSTRAINT "k" CHECK (CASE WHEN "x" THEN true END), DROP COLUMN "b";',
    ],
    [
      'DROP COLUMN',
      'ALTER TABLE "a" ADD CONSTRAINT "k" CHECK (CASE WHEN "x" THEN true ELSE false END), DROP "b";',
    ],
    // coluna nova obrigatória sem valor padrão: a versão anterior não preenche
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" integer NOT NULL;'],
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD "b" integer NOT NULL;'],
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN IF NOT EXISTS "b" integer NOT NULL;'],
    [
      NOT_NULL_WITHOUT_DEFAULT,
      'ALTER TABLE "a" ADD COLUMN "x" text, ADD COLUMN "b" numeric(10, 2) NOT NULL;',
    ],
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" integer DEFAULT NULL NOT NULL;'],
    [NOT_NULL_WITHOUT_DEFAULT, 'DO $$ BEGIN ALTER TABLE "a" ADD "b" integer NOT NULL; END $$;'],
    // parênteses em outro trecho da linha não contam como DEFAULT
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" numeric(10, 2) NOT NULL CHECK ("b" > 0);'],
    [
      NOT_NULL_WITHOUT_DEFAULT,
      'ALTER TABLE "a" ADD "b" uuid CHECK ("b" IS NOT NULL) NOT NULL REFERENCES "public"."c"("id");',
    ],
    // DEFAULT NULL entre parênteses continua sem valor
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" integer DEFAULT (NULL) NOT NULL;'],
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" text DEFAULT (NULL::text) NOT NULL;'],
    // PRIMARY KEY obriga valor mesmo sem NOT NULL
    [NOT_NULL_WITHOUT_DEFAULT, 'ALTER TABLE "a" ADD COLUMN "b" uuid PRIMARY KEY;'],
    // o SET DEFAULT da chave estrangeira não é valor padrão da coluna
    [
      NOT_NULL_WITHOUT_DEFAULT,
      'ALTER TABLE "a" ADD COLUMN "b" uuid NOT NULL REFERENCES "c"("id") ON DELETE SET DEFAULT ON UPDATE CASCADE;',
    ],
  ])('%s: o CI falha', (command, sql) => {
    expect(forbiddenCommands(sql)).toEqual([command]);
    const [finding, ...rest] = messages(withNew(sql));
    expect(rest).toEqual([]);
    expect(finding).toContain(`0001_new.sql: tem ${command}.`);
    expect(finding).toContain('-- destrutiva-aprovada: EDU-<número>');
  });

  it('a mensagem lista todos os comandos achados no arquivo', () => {
    const sql = 'DROP TABLE "x";--> statement-breakpoint\nTRUNCATE "y";';
    expect(messages(withNew(sql))[0]).toContain('tem DROP TABLE, TRUNCATE.');
  });

  it('coluna nova NOT NULL sem DEFAULT: a mensagem diz como resolver', () => {
    const [finding] = messages(withNew('ALTER TABLE "a" ADD COLUMN "b" integer NOT NULL;'));
    expect(finding).toContain('ponha um DEFAULT ou crie a coluna aceitando NULL');
  });

  it('com a marca de aprovação citando a issue, passa', () => {
    const sql =
      '-- destrutiva-aprovada: EDU-39\nDROP TABLE "bot_messages";--> statement-breakpoint\nDROP TYPE "public"."bot_message_type";';
    expect(messages(withNew(sql))).toEqual([]);
  });

  it('marca sem o código da issue não vale', () => {
    expect(messages(withNew('-- destrutiva-aprovada\nDROP TABLE "bot_messages";'))).toHaveLength(1);
    expect(messages(withNew('-- destrutiva-aprovada: bot\nDROP TABLE "bot_messages";'))).toHaveLength(1);
  });

  it('a marca não pode entrar numa migração que já existe', () => {
    const head = new Map(withNew('DROP TABLE "bot_messages";'));
    head.set('0000_init.sql', `-- destrutiva-aprovada: EDU-39\n${BASE.get('0000_init.sql')}`);
    expect(messages(head)).toEqual([
      '0000_init.sql: migração que já existe na base foi editada',
      expect.stringContaining('0001_new.sql: tem DROP TABLE.'),
    ]);
  });
});

describe('migração nova comum', () => {
  it.each([
    [
      'tabela, coluna e índice novos',
      'CREATE TABLE "b" ("id" uuid);--> statement-breakpoint\nALTER TABLE "a" ADD COLUMN "note" text;--> statement-breakpoint\nCREATE INDEX "a_note" ON "a" ("note");',
    ],
    ['sem efeito (EDU-19)', 'SELECT 1;'],
    [
      'DROP INDEX, DROP CONSTRAINT, DROP NOT NULL e DROP DEFAULT',
      'DROP INDEX "line_matched_tx";--> statement-breakpoint\nALTER TABLE "a" DROP CONSTRAINT "a_check";--> statement-breakpoint\nALTER TABLE "a" ALTER COLUMN "note" DROP NOT NULL;--> statement-breakpoint\nALTER TABLE "a" ALTER COLUMN "note" DROP DEFAULT;',
    ],
    [
      'ON DELETE de chave estrangeira',
      'ALTER TABLE "b" ADD CONSTRAINT "b_a_fk" FOREIGN KEY ("a_id") REFERENCES "public"."a"("id") ON DELETE cascade ON UPDATE no action;',
    ],
    [
      'tipo novo e valor novo de enum',
      'CREATE TYPE "public"."k" AS ENUM(\'X\');--> statement-breakpoint\nALTER TYPE "public"."k" ADD VALUE \'Y\';',
    ],
    [
      'bloco DO do drizzle que só cria chave estrangeira',
      'DO $$ BEGIN\n ALTER TABLE "b" ADD CONSTRAINT "b_a_fk" FOREIGN KEY ("a_id") REFERENCES "public"."a"("id") ON DELETE cascade;\nEXCEPTION\n WHEN duplicate_object THEN null;\nEND $$;',
    ],
    [
      'coluna nova NOT NULL com DEFAULT',
      'ALTER TABLE "a" ADD COLUMN "b" integer DEFAULT 0 NOT NULL;--> statement-breakpoint\nALTER TABLE "a" ADD "c" boolean NOT NULL DEFAULT false, ADD COLUMN "d" timestamp DEFAULT now() NOT NULL;',
    ],
    [
      'coluna nova NOT NULL com DEFAULT entre parênteses',
      'ALTER TABLE "a" ADD COLUMN "b" integer DEFAULT (0) NOT NULL;--> statement-breakpoint\nALTER TABLE "a" ADD "c" timestamp NOT NULL DEFAULT (now()), ADD COLUMN "d" numeric(10, 2) NOT NULL DEFAULT(0);',
    ],
    [
      'coluna nova NOT NULL com DEFAULT e ON DELETE SET DEFAULT',
      'ALTER TABLE "a" ADD COLUMN "b" uuid DEFAULT gen_random_uuid() NOT NULL REFERENCES "c"("id") ON DELETE SET DEFAULT;',
    ],
    [
      'coluna nova PRIMARY KEY com DEFAULT, serial ou identidade',
      'ALTER TABLE "a" ADD COLUMN "b" uuid PRIMARY KEY DEFAULT gen_random_uuid();--> statement-breakpoint\nALTER TABLE "c" ADD COLUMN "s" serial PRIMARY KEY;--> statement-breakpoint\nALTER TABLE "d" ADD "i" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY;',
    ],
    ['tabela nova com coluna NOT NULL', 'CREATE TABLE "b" ("id" uuid PRIMARY KEY, "n" integer NOT NULL);'],
    [
      'CHECK com IS NOT NULL',
      'ALTER TABLE "a" ADD COLUMN "b" integer CHECK ("b" IS NOT NULL);--> statement-breakpoint\nALTER TABLE "a" ADD CONSTRAINT "k" CHECK ("b" IS NOT NULL), ADD CHECK (CASE WHEN "b" IS NOT NULL THEN true END);',
    ],
    [
      'coluna que o banco preenche (serial, identidade, gerada)',
      'ALTER TABLE "a" ADD COLUMN "s" serial NOT NULL, ADD "t" bigserial NOT NULL;--> statement-breakpoint\nALTER TABLE "a" ADD COLUMN "i" integer GENERATED ALWAYS AS IDENTITY NOT NULL, ADD COLUMN "g" integer GENERATED ALWAYS AS ("s" * 2) STORED NOT NULL;',
    ],
    [
      'CHECK com CASE sem DROP',
      'ALTER TABLE "a" ADD CONSTRAINT "k" CHECK (CASE WHEN "x" THEN true ELSE false END);',
    ],
    [
      'comando proibido só em comentário, texto ou nome',
      '-- DROP TABLE "a";\n/* TRUNCATE "a"; */\nALTER TABLE "a" ADD COLUMN "rename" text DEFAULT \'delete from a; drop table a\';',
    ],
  ])('%s: passa', (_name, sql) => {
    expect(messages(withNew(sql))).toEqual([]);
  });
});

describe('migração que já existe na base', () => {
  it('editada: o CI falha', () => {
    const head = new Map(BASE);
    head.set('0000_init.sql', 'CREATE TABLE "a" ("id" bigint PRIMARY KEY);');
    expect(messages(head)).toEqual(['0000_init.sql: migração que já existe na base foi editada']);
  });

  it('apagada: o CI falha', () => {
    const head = new Map(BASE);
    head.delete('0000_init.sql');
    expect(messages(head)).toEqual(['0000_init.sql: migração que já existe na base foi apagada']);
  });

  it('snapshot editado: o CI falha', () => {
    const head = new Map(BASE);
    head.set('meta/0000_snapshot.json', '{"id":"outro"}');
    expect(messages(head)).toEqual(['meta/0000_snapshot.json: migração que já existe na base foi editada']);
  });

  it('entrada do diário trocada: o CI falha; entrada nova no fim passa', () => {
    const head = new Map(BASE);
    head.set('meta/_journal.json', journal('0000_outra'));
    expect(messages(head)).toEqual([
      'meta/_journal.json: entradas que já existem no diário das migrações mudaram',
    ]);
    expect(messages(withNew('SELECT 1;'))).toEqual([]);
  });
});

describe('abertura de permissão em migração (E6)', () => {
  it.each([
    ['GRANT ... TO PUBLIC', 'GRANT SELECT ON TABLE "public"."users" TO PUBLIC;'],
    ['GRANT ... TO PUBLIC', 'GRANT USAGE ON SCHEMA public TO finah_app, PUBLIC;'],
    [
      'GRANT ... TO PUBLIC',
      'ALTER DEFAULT PRIVILEGES FOR ROLE finah_provisioner IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC;',
    ],
    ['GRANT ... TO PUBLIC', 'DO $$ BEGIN GRANT ALL ON TABLE "a" TO PUBLIC; END $$;'],
    [
      'SECURITY DEFINER',
      'CREATE FUNCTION "public"."f"() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$;',
    ],
    ['SECURITY DEFINER', 'ALTER FUNCTION "public"."f"() SECURITY\n  DEFINER;'],
    ['ALTER ROLE', 'ALTER ROLE "finah_app" WITH SUPERUSER;'],
    ['ALTER ROLE', 'ALTER USER finah_app SUPERUSER;'],
    ['CREATE ROLE', 'CREATE ROLE evil LOGIN;'],
    ['CREATE ROLE', 'CREATE USER evil LOGIN;'],
    ['GRANT ... TO PUBLIC', 'GRANT SELECT ON TABLE "a" TO "public";'],
    ['GRANT ... TO PUBLIC', 'GRANT USAGE ON SCHEMA "x" TO finah_app, "PUBLIC";'],
    [ROLE_GRANT, 'GRANT finah_admin TO finah_app;'],
    ['ALTER ROLE', 'ALTER GROUP finah_admin ADD USER finah_app;'],
    ['CREATE ROLE', 'CREATE GROUP g;'],
    [ROLE_GRANT, 'GRANT "finah_admin" TO "finah_app" WITH ADMIN OPTION;'],
    [DYNAMIC_EXECUTE, "DO $$ BEGIN EXECUTE 'GRANT SELECT ON TABLE a TO PUBLIC'; END $$;"],
    [DYNAMIC_EXECUTE, "DO $$ BEGIN EXECUTE format('ALTER ROLE %I SUPERUSER', 'x'); END $$;"],
    [
      DYNAMIC_EXECUTE,
      'CREATE FUNCTION "f"() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF true THEN EXECUTE \'SELECT 1\'; END IF; END $$;',
    ],
    [UNICODE_IDENTIFIER, 'GRANT SELECT ON TABLE "a" TO U&"\\0070ublic";'],
    [UNICODE_IDENTIFIER, 'GRANT SELECT ON TABLE "a" TO U&"p\\0075blic";'],
    [UNICODE_IDENTIFIER, 'GRANT SELECT ON TABLE "a" TO u&"\\+000070ublic";'],
    [UNICODE_IDENTIFIER, 'GRANT SELECT ON TABLE "a" TO U&"!0070ublic" UESCAPE \'!\';'],
    [UNICODE_IDENTIFIER, 'DO $$ BEGIN GRANT SELECT ON TABLE "a" TO U&"\\0070ublic"; END $$;'],
    [UNICODE_IDENTIFIER, 'CREATE TABLE U&"\\0061" ("id" int);'],
    [UNICODE_IDENTIFIER, 'CREATE TABLE U&"public" ("id" int);'],
    // aspa solta dentro de texto com cifrão ou de comentário de bloco aninhado não esconde o comando seguinte
    ['GRANT ... TO PUBLIC', 'SELECT $x$\'$x$; GRANT SELECT ON TABLE "t" TO PUBLIC; -- \''],
    [
      'GRANT ... TO PUBLIC',
      'DO $$ BEGIN PERFORM $q$\'$q$; END $$; GRANT SELECT ON TABLE "t" TO PUBLIC; -- \'',
    ],
    ['GRANT ... TO PUBLIC', '/* /* */ \' */ GRANT SELECT ON TABLE "t" TO PUBLIC; -- \''],
    ['GRANT ... TO PUBLIC', '-- x\rGRANT SELECT ON TABLE "t" TO PUBLIC;'],
    [
      'GRANT ... TO PUBLIC',
      'SELECT a$b$ FROM "t"; SELECT \'$b$\'; GRANT SELECT ON TABLE "t" TO PUBLIC; -- \'',
    ],
  ])('%s: o CI falha mesmo com -- destrutiva-aprovada', (command, sql) => {
    expect(forbiddenPrivilegeCommands(sql)).toEqual([command]);
    const head = withNew(`-- destrutiva-aprovada: EDU-99\n${sql}`);
    const findings = checkMigrations(BASE, head, { dir: 'drizzle' });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe('0001_new.sql');
    expect(findings[0]?.message).toContain(command);
  });

  it('arquivo listado em securityAllowlist revisada pela Cibersecurity passa', () => {
    const head = withNew('GRANT SELECT ON TABLE "public"."users" TO PUBLIC;');
    expect(
      checkMigrations(BASE, head, {
        dir: 'drizzle-central',
        securityAllowlist: new Set(['drizzle-central/0001_new.sql']),
      }),
    ).toEqual([]);
    // Outra pasta com mesmo nome de arquivo não é liberada.
    expect(
      checkMigrations(BASE, head, {
        dir: 'drizzle',
        securityAllowlist: new Set(['drizzle-central/0001_new.sql']),
      }),
    ).toHaveLength(1);
  });

  it.each([
    ['GRANT para papel específico em schema public', 'GRANT SELECT ON TABLE public.users TO finah_app;'],
    ['REVOKE FROM PUBLIC', 'REVOKE ALL ON FUNCTION "public"."accounts_guard"() FROM PUBLIC;'],
    ['nome "public" de esquema antes do TO', 'GRANT SELECT ON TABLE "public"."users" TO "finah_app";'],
    ['GRANT EXECUTE de função a papel', 'GRANT EXECUTE ON FUNCTION "public"."f"() TO finah_app;'],
    [
      'REVOKE EXECUTE padrão de funções',
      'ALTER DEFAULT PRIVILEGES FOR ROLE finah_provisioner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;',
    ],
    [
      'gatilho com EXECUTE FUNCTION e EXECUTE PROCEDURE',
      'CREATE TRIGGER "t" BEFORE UPDATE ON "a" FOR EACH ROW EXECUTE FUNCTION "public"."f"();\nCREATE TRIGGER "u" BEFORE DELETE ON "a" FOR EACH ROW EXECUTE PROCEDURE f();',
    ],
    ['coluna com execute no nome', 'ALTER TABLE "a" ADD COLUMN execute_after date;'],
    [
      'Unicode só em comentário, string e nome comum',
      '-- U&"\\0070ublic"\nSELECT \'U&"p\\0075blic"\', U&\'\\0070ublic\', "U&!0070ublic" FROM "a";',
    ],
    [
      'termos só em comentário ou string',
      '-- GRANT ALL TO PUBLIC; SECURITY DEFINER; ALTER ROLE finah_app;\nALTER TABLE "a" ADD COLUMN "note" text DEFAULT \'GRANT SELECT TO PUBLIC; SECURITY DEFINER; ALTER ROLE x\';',
    ],
    ['corpo $$ com texto entre aspas', "DO $$ BEGIN RAISE NOTICE 'it''s'; END $$;"],
    [
      'termos só em comentário de bloco aninhado ou texto com cifrão',
      '/* fora /* dentro */ GRANT ALL ON TABLE a TO PUBLIC; DROP TABLE a; */ SELECT $t$it\'s$t$, "a$b$" FROM "a";',
    ],
  ])('%s: passa sem falso positivo', (_name, sql) => {
    expect(forbiddenPrivilegeCommands(sql)).toEqual([]);
    expect(checkMigrations(BASE, withNew(sql), { dir: 'drizzle' })).toEqual([]);
  });
});

describe('texto que o banco pode ler de outro jeito', () => {
  it.each([
    // a barra invertida antes da aspa muda onde o texto termina se o ajuste padrão de texto for desligado
    [PLAIN_BACKSLASH, "SELECT 'a\\' '; GRANT SELECT ON TABLE t TO PUBLIC; -- ';"],
    [
      PLAIN_BACKSLASH,
      "SELECT set_config('standard_conforming_strings', 'off', false);--> statement-breakpoint\nSELECT 'a\\' '; GRANT SELECT ON TABLE t TO PUBLIC; -- ';",
    ],
    [PLAIN_BACKSLASH, "SELECT 'a\\' '; DROP TABLE t2; -- ';"],
    // corpo entre aspas não é lido pela conferência
    [QUOTED_BODY, "DO 'BEGIN GRANT SELECT ON TABLE t TO PUBLIC; END';"],
    [QUOTED_BODY, "DO E'BEGIN DROP TABLE t2; END';"],
    [QUOTED_BODY, "DO LANGUAGE plpgsql 'BEGIN GRANT SELECT ON TABLE t TO PUBLIC; END';"],
    [
      QUOTED_BODY,
      "CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE plpgsql AS 'BEGIN DROP TABLE t2; END';",
    ],
    [QUOTED_BODY, "CREATE PROCEDURE p() LANGUAGE sql AS 'GRANT SELECT ON TABLE t TO PUBLIC';"],
    // corpo entre aspas no meio de um bloco ou com prefixo U&
    [QUOTED_BODY, "DO $$ BEGIN DO 'BEGIN GRANT SELECT ON TABLE t TO PUBLIC; END'; END $$;"],
    [QUOTED_BODY, "DO $$ BEGIN IF true THEN DO 'BEGIN DROP TABLE t2; END'; END IF; END $$;"],
    [
      QUOTED_BODY,
      "DO $$ BEGIN CREATE FUNCTION f() RETURNS void LANGUAGE sql AS 'GRANT SELECT ON TABLE t TO PUBLIC'; PERFORM f(); END $$;",
    ],
    [
      QUOTED_BODY,
      "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS U&'GRANT SELECT ON TABLE t TO PUBLIC'; SELECT f();",
    ],
  ])('%s: as duas conferências reprovam, mesmo com -- destrutiva-aprovada', (finding, sql) => {
    expect(forbiddenCommands(sql)).toEqual([finding]);
    expect(forbiddenPrivilegeCommands(sql)).toEqual([finding]);
    const findings = checkMigrations(BASE, withNew(`-- destrutiva-aprovada: EDU-99\n${sql}`), {
      dir: 'drizzle',
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain(finding);
  });

  it.each([
    ['texto com E e aspa dobrada', "SELECT E'a\\\\b', E'it\\'s', 'it''s' FROM \"a\";"],
    ['barra que não muda o fim do texto', "SELECT 'C:\\pasta', U&'\\0070ublic' FROM \"a\";"],
    [
      'corpo com cifrão em DO e função',
      "DO LANGUAGE plpgsql $$ BEGIN NULL; END $$;--> statement-breakpoint\nCREATE FUNCTION f(a text DEFAULT 'x') RETURNS text LANGUAGE sql AS $$ SELECT a $$;--> statement-breakpoint\nCREATE FUNCTION g() RETURNS int LANGUAGE sql RETURN 1;",
    ],
  ])('%s: passa sem falso positivo', (_name, sql) => {
    expect(forbiddenCommands(sql)).toEqual([]);
    expect(forbiddenPrivilegeCommands(sql)).toEqual([]);
    expect(checkMigrations(BASE, withNew(sql), { dir: 'drizzle' })).toEqual([]);
  });
});

describe.each(['drizzle', 'drizzle-central'])('o histórico da pasta %s/', (folder) => {
  const dir = join(import.meta.dirname, '..', folder);
  const files: MigrationFiles = new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [
        relative(dir, join(e.parentPath, e.name)),
        readFileSync(join(e.parentPath, e.name), 'utf8'),
      ]),
  );

  it('sem mudança, passa', () => {
    expect(checkMigrations(files, files, { dir: folder })).toEqual([]);
  });

  it('nenhuma migração existente seria reprovada nem como nova', () => {
    expect(checkMigrations(new Map(), files, { dir: folder })).toEqual([]);
  });
});
