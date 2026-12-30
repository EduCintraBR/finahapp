/**
 * Cria e atualiza de forma idempotente os papéis do Postgres (`finah_app`, `finah_provisioner`, `finah_admin`),
 * os donos de objetos e os privilégios mínimos do banco atual (EDU-76).
 *
 * Dev: `pnpm db:roles`. Docker: `node dist/roles.mjs` (conexão de superusuário em `DATABASE_URL`).
 * As senhas vêm só do ambiente (`FINAH_APP_DB_PASSWORD`, `FINAH_PROVISIONER_DB_PASSWORD`), nunca são impressas
 * e não vão em texto puro no SQL: entram já como verificador SCRAM-SHA-256, com `log_statement = 'none'` na transação.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

export const ROLES = {
  app: 'finah_app',
  provisioner: 'finah_provisioner',
  admin: 'finah_admin',
} as const;

export interface RolesConfig {
  databaseUrl: string;
  appPassword: string;
  provisionerPassword: string;
}

export interface RolePasswords {
  appPassword: string;
  provisionerPassword: string;
}

const SCRAM_DEFAULT_ITERATIONS = 4096;
const SCRAM_SALT_BYTES = 16;
const SCRAM_KEY_BYTES = 32;
const SCRAM_VERIFIER_RE =
  /^SCRAM-SHA-256\$([1-9]\d*):([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/;

function requireEnv(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`${name} não definida.`);
  }
  if (value.includes('\0')) {
    throw new Error(`${name} contém caractere inválido.`);
  }
  return value;
}

export function rolesConfigFromEnv(env: Record<string, string | undefined> = process.env): RolesConfig {
  return {
    databaseUrl: requireEnv(env, 'DATABASE_URL'),
    appPassword: requireEnv(env, 'FINAH_APP_DB_PASSWORD'),
    provisionerPassword: requireEnv(env, 'FINAH_PROVISIONER_DB_PASSWORD'),
  };
}

function scramKeys(password: string, salt: Buffer, iterations: number) {
  const saltedPassword = pbkdf2Sync(password, salt, iterations, SCRAM_KEY_BYTES, 'sha256');
  const clientKey = createHmac('sha256', saltedPassword).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', saltedPassword).update('Server Key').digest();
  return { storedKey, serverKey };
}

/**
 * Gera um verificador `SCRAM-SHA-256$iter:salt$stored:server` no formato aceito diretamente pelo Postgres
 * em `CREATE/ALTER ROLE ... PASSWORD '...'`, evitando enviar a senha em claro no SQL.
 */
export function buildScramSha256Verifier(
  password: string,
  salt: Buffer = randomBytes(SCRAM_SALT_BYTES),
  iterations = SCRAM_DEFAULT_ITERATIONS,
): string {
  if (password.length === 0 || password.includes('\0')) {
    throw new Error('Senha inválida para SCRAM-SHA-256.');
  }
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error('Número de iterações inválido para SCRAM-SHA-256.');
  }
  const { storedKey, serverKey } = scramKeys(password, salt, iterations);
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** Confere se um verificador armazenado em `pg_authid.rolpassword` já corresponde à senha informada. */
export function verifyScramSha256Verifier(password: string, verifier: string | null | undefined): boolean {
  if (!verifier) return false;
  const match = SCRAM_VERIFIER_RE.exec(verifier);
  if (!match) return false;
  const iterations = Number(match[1]);
  if (!Number.isSafeInteger(iterations) || iterations < 1) return false;
  const salt = Buffer.from(match[2]!, 'base64');
  const expectedStored = Buffer.from(match[3]!, 'base64');
  const expectedServer = Buffer.from(match[4]!, 'base64');
  if (expectedStored.length !== SCRAM_KEY_BYTES || expectedServer.length !== SCRAM_KEY_BYTES) return false;
  const { storedKey, serverKey } = scramKeys(password, salt, iterations);
  return timingSafeEqual(storedKey, expectedStored) && timingSafeEqual(serverKey, expectedServer);
}

/** Remove senhas e credenciais de URL de qualquer mensagem antes de escrever no stderr. */
export function sanitizeErrorMessage(err: unknown, secrets: readonly string[]): string {
  let text = err instanceof Error ? err.message : String(err);
  text = text.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3');
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      text = text.replaceAll(secret, '[REDACTED]');
    }
  }
  return text;
}

export function quoteIdent(ident: string): string {
  return `"${ident.replaceAll('"', '""')}"`;
}

function assertValidScramVerifier(verifier: string): string {
  if (!SCRAM_VERIFIER_RE.test(verifier)) {
    throw new Error('Verificador SCRAM-SHA-256 malformado.');
  }
  return verifier;
}

export type SqlExecutor = Pick<postgres.Sql, 'unsafe'>;

interface RoleSpec {
  name: string;
  attrs: string;
  password: string | null;
}

async function ensureRole(tx: SqlExecutor, spec: RoleSpec): Promise<void> {
  const rows = await tx.unsafe<{ rolpassword: string | null }[]>(
    'SELECT rolpassword FROM pg_authid WHERE rolname = $1',
    [spec.name],
  );
  const ident = quoteIdent(spec.name);

  if (rows.length === 0) {
    if (spec.password === null) {
      await tx.unsafe(`CREATE ROLE ${ident} WITH ${spec.attrs} PASSWORD NULL`);
    } else {
      const verifier = assertValidScramVerifier(buildScramSha256Verifier(spec.password));
      await tx.unsafe(`CREATE ROLE ${ident} WITH ${spec.attrs} PASSWORD '${verifier}'`);
    }
    return;
  }

  const currentPassword = rows[0]!.rolpassword;
  if (spec.password === null) {
    if (currentPassword !== null) {
      await tx.unsafe(`ALTER ROLE ${ident} WITH ${spec.attrs} PASSWORD NULL`);
    } else {
      await tx.unsafe(`ALTER ROLE ${ident} WITH ${spec.attrs}`);
    }
    return;
  }

  if (verifyScramSha256Verifier(spec.password, currentPassword)) {
    // Senha já está em SCRAM-SHA-256 com o mesmo valor: não reescreve `pg_authid.rolpassword`.
    await tx.unsafe(`ALTER ROLE ${ident} WITH ${spec.attrs}`);
  } else {
    const verifier = assertValidScramVerifier(buildScramSha256Verifier(spec.password));
    await tx.unsafe(`ALTER ROLE ${ident} WITH ${spec.attrs} PASSWORD '${verifier}'`);
  }
}

export async function transferSchemaObjectsOwner(
  tx: SqlExecutor,
  schemaName: string,
  targetOwner: string,
): Promise<void> {
  const schemaIdent = quoteIdent(schemaName);
  const ownerIdent = quoteIdent(targetOwner);

  // 1. Tabelas, views e views materializadas (transferir tabelas já transfere sequências ligadas por IDENTITY/SERIAL).
  const relations = await tx.unsafe<{ relname: string; relkind: string }[]>(
    `SELECT c.relname, c.relkind::text AS relkind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relkind IN ('r', 'p', 'f', 'v', 'm')
        AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = $2)
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_class'::regclass
             AND d.objid = c.oid
             AND d.deptype = 'e'
        )
      ORDER BY c.relname`,
    [schemaName, targetOwner],
  );
  for (const rel of relations) {
    const qualified = `${schemaIdent}.${quoteIdent(rel.relname)}`;
    const kind = rel.relkind === 'v' ? 'VIEW' : rel.relkind === 'm' ? 'MATERIALIZED VIEW' : 'TABLE';
    await tx.unsafe(`ALTER ${kind} ${qualified} OWNER TO ${ownerIdent}`);
  }

  // 2. Sequências soltas que ainda tenham outro dono.
  const sequences = await tx.unsafe<{ relname: string }[]>(
    `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relkind = 'S'
        AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = $2)
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_class'::regclass
             AND d.objid = c.oid
             AND d.deptype = 'e'
        )
      ORDER BY c.relname`,
    [schemaName, targetOwner],
  );
  for (const seq of sequences) {
    await tx.unsafe(`ALTER SEQUENCE ${schemaIdent}.${quoteIdent(seq.relname)} OWNER TO ${ownerIdent}`);
  }

  // 3. Tipos definidos pelo usuário (ENUMs, domínios, ranges e compostos soltos).
  const types = await tx.unsafe<{ typname: string }[]>(
    `SELECT t.typname
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = $1
        AND (
          t.typtype IN ('e', 'd', 'r')
          OR (
            t.typtype = 'c'
            AND EXISTS (
              SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'
            )
          )
        )
        AND t.typowner <> (SELECT oid FROM pg_roles WHERE rolname = $2)
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_type'::regclass
             AND d.objid = t.oid
             AND d.deptype = 'e'
        )
      ORDER BY t.typname`,
    [schemaName, targetOwner],
  );
  for (const type of types) {
    await tx.unsafe(`ALTER TYPE ${schemaIdent}.${quoteIdent(type.typname)} OWNER TO ${ownerIdent}`);
  }

  // 4. Funções, procedimentos e agregados.
  const routines = await tx.unsafe<{ proname: string; prokind: string; identity_args: string }[]>(
    `SELECT p.proname,
            p.prokind::text AS prokind,
            pg_get_function_identity_arguments(p.oid) AS identity_args
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1
        AND p.proowner <> (SELECT oid FROM pg_roles WHERE rolname = $2)
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_proc'::regclass
             AND d.objid = p.oid
             AND d.deptype = 'e'
        )
      ORDER BY p.proname, identity_args`,
    [schemaName, targetOwner],
  );
  for (const fn of routines) {
    const kind = fn.prokind === 'p' ? 'PROCEDURE' : fn.prokind === 'a' ? 'AGGREGATE' : 'FUNCTION';
    await tx.unsafe(
      `ALTER ${kind} ${schemaIdent}.${quoteIdent(fn.proname)}(${fn.identity_args}) OWNER TO ${ownerIdent}`,
    );
  }
}

export interface DatabasePrivilegesOptions {
  /**
   * Também zera o acesso a funções em `public`, `drizzle` e `pgboss` e dá `EXECUTE` ao `finah_app` só nas
   * assinaturas da lista (já normalizadas, `schema.nome(tipos)`). Usado nos bancos das Famílias.
   */
  routines?: { appExecuteFunctions: ReadonlySet<string> };
  /**
   * Padrão `true`. Com `false`, pula tudo do schema `pgboss` (criar, dono, objetos e REVOKEs) e o
   * `ALTER DEFAULT PRIVILEGES FOR ROLE finah_app` do ramo `routines`: são os únicos passos que exigem agir como
   * `finah_app`. Usado pelo provisioner (EDU-87), que roda como `finah_provisioner` num banco novo sem pg-boss.
   */
  pgboss?: boolean;
}

/**
 * Bloco único de donos e privilégios mínimos de um banco do Finah (banco principal em `applyRoles`, Famílias em
 * `applyHouseholdDatabasePrivileges`). Roda dentro da transação de quem chama, como superusuário (ou como
 * `finah_provisioner` dono do banco, com `pgboss: false`); não cria nem altera papéis e não lê senhas.
 */
export async function applyDatabasePrivileges(
  tx: SqlExecutor,
  dbName: string,
  { routines, pgboss = true }: DatabasePrivilegesOptions = {},
): Promise<void> {
  const dbIdent = quoteIdent(dbName);
  const appIdent = quoteIdent(ROLES.app);
  const provIdent = quoteIdent(ROLES.provisioner);
  const adminIdent = quoteIdent(ROLES.admin);

  // CONNECT só para app e provisioner (PUBLIC e finah_admin sem CONNECT).
  await tx.unsafe(`REVOKE ALL ON DATABASE ${dbIdent} FROM PUBLIC, ${appIdent}, ${provIdent}, ${adminIdent}`);
  await tx.unsafe(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${appIdent}`);
  await tx.unsafe(`GRANT CONNECT, CREATE ON DATABASE ${dbIdent} TO ${provIdent}`);

  // Schemas e donos.
  await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle" AUTHORIZATION ${provIdent}`);
  if (pgboss) {
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "pgboss" AUTHORIZATION ${appIdent}`);
  }
  await tx.unsafe(`ALTER SCHEMA "public" OWNER TO ${provIdent}`);
  await tx.unsafe(`ALTER SCHEMA "drizzle" OWNER TO ${provIdent}`);
  if (pgboss) {
    await tx.unsafe(`ALTER SCHEMA "pgboss" OWNER TO ${appIdent}`);
  }

  await transferSchemaObjectsOwner(tx, 'public', ROLES.provisioner);
  await transferSchemaObjectsOwner(tx, 'drizzle', ROLES.provisioner);
  if (pgboss) {
    await transferSchemaObjectsOwner(tx, 'pgboss', ROLES.app);
  }

  // Privilégios em `public`: finah_app só com USAGE no schema, DML nas tabelas e uso das sequências.
  await tx.unsafe(`REVOKE ALL ON SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  await tx.unsafe(`GRANT USAGE ON SCHEMA "public" TO ${appIdent}`);

  await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  await tx.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO ${appIdent}`);

  await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  await tx.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO ${appIdent}`);

  // Funções (só com `routines`): zera PUBLIC, finah_app e finah_admin em public; reaplica só a lista fechada.
  if (routines) {
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    if (routines.appExecuteFunctions.size > 0) {
      const publicRoutines = await tx.unsafe<{ regproc: string; signature: string }[]>(
        `SELECT p.oid::regprocedure::text AS regproc,
                n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
          ORDER BY signature`,
      );
      for (const r of publicRoutines) {
        if (routines.appExecuteFunctions.has(r.signature)) {
          await tx.unsafe(`GRANT EXECUTE ON ROUTINE ${r.regproc} TO ${appIdent}`);
        }
      }
    }
    // Sem IN SCHEMA: o EXECUTE de PUBLIC é padrão global e não sai com ALTER DEFAULT PRIVILEGES de um esquema.
    await tx.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
    if (pgboss) {
      await tx.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${appIdent} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
      );
    }
  }

  // `audit_log` é append-only para o app: só SELECT e INSERT.
  const [auditExists] = await tx.unsafe<{ exists: boolean }[]>(
    `SELECT to_regclass('public.audit_log') IS NOT NULL AS exists`,
  );
  if (auditExists?.exists) {
    await tx.unsafe(`REVOKE ALL ON TABLE "public"."audit_log" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`GRANT SELECT, INSERT ON TABLE "public"."audit_log" TO ${appIdent}`);
  }

  // Privilégios padrão para tabelas e sequências criadas futuramente por `finah_provisioner` em `public`.
  await tx.unsafe(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON TABLES FROM PUBLIC, ${appIdent}, ${adminIdent}`,
  );
  await tx.unsafe(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appIdent}`,
  );
  await tx.unsafe(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM PUBLIC, ${appIdent}, ${adminIdent}`,
  );
  await tx.unsafe(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO ${appIdent}`,
  );

  // `drizzle`: só `finah_provisioner` (dono).
  await tx.unsafe(`REVOKE ALL ON SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  if (routines) {
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
  }

  // `pgboss`: só `finah_app` (dono), inclusive no que ele criar depois.
  if (!pgboss) return;
  const others = `PUBLIC, ${adminIdent}, ${provIdent}`;
  await tx.unsafe(`REVOKE ALL ON SCHEMA "pgboss" FROM ${others}`);
  await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "pgboss" FROM ${others}`);
  await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "pgboss" FROM ${others}`);
  if (routines) {
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "pgboss" FROM ${others}`);
  }
  for (const kind of ['TABLES', 'SEQUENCES', ...(routines ? ['ROUTINES'] : []), 'TYPES']) {
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${appIdent} IN SCHEMA "pgboss" REVOKE ALL ON ${kind} FROM ${others}`,
    );
  }
}

export async function applyRoles(sql: postgres.Sql, passwords: RolePasswords): Promise<void> {
  if (
    !passwords.appPassword ||
    passwords.appPassword.trim().length === 0 ||
    passwords.appPassword.includes('\0')
  ) {
    throw new Error('FINAH_APP_DB_PASSWORD inválida.');
  }
  if (
    !passwords.provisionerPassword ||
    passwords.provisionerPassword.trim().length === 0 ||
    passwords.provisionerPassword.includes('\0')
  ) {
    throw new Error('FINAH_PROVISIONER_DB_PASSWORD inválida.');
  }

  await sql.begin(async (tx) => {
    const [ctx] = await tx.unsafe<{ is_superuser: boolean; db_name: string }[]>(
      `SELECT current_setting('is_superuser') = 'on' AS is_superuser, current_database() AS db_name`,
    );
    if (!ctx?.is_superuser) {
      throw new Error('Conexão precisa ser superusuário.');
    }

    // Com a versão anterior no ar (EDU-151), trocar dono de tabela não pode esperar trava sem fim.
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    // Evita DDL de CREATE/ALTER ROLE no log do Postgres (Cibersecurity, seção 5, item 7) e fixa SCRAM-SHA-256.
    await tx.unsafe(`SET LOCAL log_statement = 'none'`);
    await tx.unsafe(`SET LOCAL password_encryption = 'scram-sha-256'`);

    await ensureRole(tx, {
      name: ROLES.app,
      attrs: 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION',
      password: passwords.appPassword,
    });
    await ensureRole(tx, {
      name: ROLES.provisioner,
      attrs: 'LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION',
      password: passwords.provisionerPassword,
    });
    await ensureRole(tx, {
      name: ROLES.admin,
      attrs: 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION',
      password: null,
    });

    await applyDatabasePrivileges(tx, ctx.db_name);
  });
}

// O nome do arquivo também conta: empacotado junto em outro script (dist/central.mjs), `import.meta.url` é o do
// pacote, e sem isso este bloco rodaria lá também.
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])roles\.(ts|mjs)$/.test(entry);
if (isMain) {
  let config: RolesConfig;
  try {
    config = rolesConfigFromEnv(process.env);
  } catch (err) {
    console.error(`[roles] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const client = postgres(config.databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await applyRoles(client, {
      appPassword: config.appPassword,
      provisionerPassword: config.provisionerPassword,
    });
    console.log('[roles] papéis e privilégios aplicados.');
  } catch (err) {
    console.error(
      `[roles] falhou: ${sanitizeErrorMessage(err, [config.appPassword, config.provisionerPassword])}`,
    );
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
