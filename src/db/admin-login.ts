/**
 * Login do painel no banco central (EDU-97, Famílias F4-1). O painel entra como `finah_admin_login` e trabalha sempre
 * como `finah_admin`: a troca de papel é configuração do próprio login no central, feita por `applyCentralGrants`.
 * O login não herda nada, então sem a troca ele não lê nem grava tabela nenhuma.
 *
 * Usado na publicação (passo `grants` do central), na partida do painel e no healthcheck dele.
 */
import { ROLES, type SqlExecutor } from './roles';

/** Configuração do login no central. O `role` é o que faz a conexão nascer como `finah_admin`. */
export const ADMIN_LOGIN_SETTINGS = {
  role: ROLES.admin,
  statement_timeout: '15s',
  idle_in_transaction_session_timeout: '15s',
} as const;

/** A conexão nasceu como deveria? Sem a permissão de trocar de papel, ela abre sem erro e só falha na 1ª consulta. */
export async function hasAdminIdentity(sql: SqlExecutor): Promise<boolean> {
  const [who] = await sql.unsafe<{ cur: string; ses: string }[]>(
    'SELECT current_user AS cur, session_user AS ses',
  );
  return who?.cur === ROLES.admin && who.ses === ROLES.adminLogin;
}

/**
 * Confere no catálogo se o login do painel está exatamente como foi criado e devolve a lista do que está diferente
 * (vazia = certo). Roda no banco central, como superusuário ou como o próprio painel: só lê catálogo público.
 */
export async function adminLoginProblems(sql: SqlExecutor): Promise<string[]> {
  const problems: string[] = [];

  const [role] = await sql.unsafe<Record<string, boolean | number>[]>(
    `SELECT rolinherit, rolconnlimit, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
       FROM pg_roles WHERE rolname = $1`,
    [ROLES.adminLogin],
  );
  if (!role) return ['o papel não existe'];
  const { rolconnlimit, ...flags } = role;
  for (const [name, on] of Object.entries(flags)) if (on) problems.push(`atributo ${name}`);
  if (rolconnlimit !== 3) problems.push('limite de conexões');

  const memberships = await sql.unsafe<{ entry: string }[]>(
    `SELECT format('%s inherit=%s set=%s admin=%s', roleid::regrole, inherit_option, set_option, admin_option) AS entry
       FROM pg_auth_members WHERE member = $1::regrole`,
    [ROLES.adminLogin],
  );
  if (memberships.length !== 1 || memberships[0]!.entry !== `${ROLES.admin} inherit=f set=t admin=f`) {
    problems.push('participação em papéis');
  }

  const settings = await sql.unsafe<{ here: boolean; entry: string }[]>(
    `SELECT COALESCE(d.datname = current_database(), false) AS here, unnest(s.setconfig) AS entry
       FROM pg_db_role_setting s LEFT JOIN pg_database d ON d.oid = s.setdatabase
      WHERE s.setrole = $1::regrole`,
    [ROLES.adminLogin],
  );
  const expected = Object.entries(ADMIN_LOGIN_SETTINGS).map(([k, v]) => `${k}=${v}`);
  if (
    settings.some((s) => !s.here) ||
    settings
      .map((s) => s.entry)
      .sort()
      .join() !== expected.sort().join()
  ) {
    problems.push('configuração do login');
  }

  // Dono ou permissão direta em qualquer objeto do cluster: só vale o CONNECT no central.
  const [direct] = await sql.unsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n
       FROM pg_shdepend
      WHERE refclassid = 'pg_authid'::regclass AND refobjid = $1::regrole
        AND NOT (deptype = 'a' AND classid = 'pg_database'::regclass
                 AND objid = (SELECT oid FROM pg_database WHERE datname = current_database()))`,
    [ROLES.adminLogin],
  );
  if (direct?.n !== 0) problems.push('permissão direta ou dono de objeto');

  // O que o login alcança de fato no central, contando o que vier de PUBLIC.
  const reachable = await sql.unsafe<{ name: string }[]>(
    `WITH ns AS (SELECT oid, nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema')
     SELECT c.relname::text AS name
       FROM pg_class c JOIN ns ON ns.oid = c.relnamespace
      WHERE CASE WHEN c.relkind = 'S' THEN has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE')
                 WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
                   has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   OR has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                 ELSE false END
     UNION ALL
     SELECT p.proname || '()'
       FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace
      WHERE has_function_privilege($1, p.oid, 'EXECUTE')
         OR (p.prosecdef AND has_function_privilege('public', p.oid, 'EXECUTE'))
      ORDER BY 1`,
    [ROLES.adminLogin],
  );
  if (reachable.length > 0) problems.push(`acesso a ${reachable.map((r) => r.name).join(', ')}`);

  return problems;
}
