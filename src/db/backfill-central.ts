/**
 * Cópia das contas de `users` para o banco central `finah_central` (EDU-81, Famílias F1-2).
 * Fase A da migração: não apaga nem altera nada no banco da Família.
 *
 * Roda à parte, à mão no servidor, pelo serviço `backfill` do Compose (perfil `backfill`, nunca no `migrate` nem no
 * `up`), em dois passos separados por papel mínimo (nunca superusuário e sem `AUTH_SECRET` no ambiente):
 *
 *   1. `node dist/backfill-central.mjs household`   (`finah_provisioner`): registra a Família 1 em `households`
 *                                                   com `db_name = current_database()` da conexão da Família.
 *   2. `node dist/backfill-central.mjs accounts`    (`finah_app`): lê `users` e grava `accounts` e `memberships`
 *                                                   numa transação só no central.
 *   3. `node dist/backfill-central.mjs --conferir`  (`finah_app`, só leitura): compara o conteúdo das colunas de login
 *                                                   e imprime `IGUAL` ou `DIFERENTE`, contagens e papéis (só 1º nome).
 *
 * Regras (contrato do Arquiteto + requisitos A1–A8 da Cibersecurity):
 * - A1: lê `central_meta.key = 'backfill_closed'` antes de tudo; se existir (gravada pela EDU-82), recusa sem gravar.
 * - A2: `ON CONFLICT (id) DO NOTHING` em `households` e `accounts` (e `ON CONFLICT (account_id) DO NOTHING` em
 *   `memberships`); nunca sobrescreve nada.
 * - A3: `accounts.id = users.id`; e-mail em minúsculas; e-mail repetido ignorando caixa, mesmo e-mail com outro id,
 *   0 usuários ou mais de 2 usuários abortam tudo sem gravar nada.
 * - A4: log só com contagens e IGUAL/DIFERENTE (no `--conferir`, também 1º nome = papel); erro do Postgres só com
 *   código e tabela, nunca `detail`, e-mail, hash ou segredo.
 * - A5: `totp_secret` e hashes copiados byte a byte, ainda cifrados; não importa `secret-box` nem lê `AUTH_SECRET`.
 * - A6: passo 1 exige `finah_provisioner`; passo 2 e `--conferir` exigem `finah_app`; nunca superusuário.
 * - A7: `db_name` lido de `current_database()` na conexão da Família e validado (C4); papel fixo no código
 *   (`created_at` mais antigo = `titular`, o outro = `conjuge`; empate de `created_at` aborta).
 */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { assertDatabaseName, CENTRAL_DB } from './central';
import { centralDatabaseUrl } from './central-setup';
import { ROLES, sanitizeErrorMessage } from './roles';

/** Chave gravada em `central_meta` pela migração da EDU-82 para fechar definitivamente a cópia. */
export const BACKFILL_CLOSED_KEY = 'backfill_closed';

/** UUID fixo da Família 1 no banco central (permite `ON CONFLICT (id) DO NOTHING` idempotente e releitura exata). */
export const FOUNDING_HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';

/** Campos de login copiados e conferidos (mesmo nome em `users` e `accounts`). */
export const LOGIN_COLUMNS = [
  'id',
  'email',
  'name',
  'password_hash',
  'totp_secret',
  'totp_pending_secret',
  'totp_enabled_at',
  'totp_last_step',
  'recovery_code_hashes',
  'pending_recovery_code_hashes',
  'session_version',
  'created_at',
] as const;

export interface BackfillOptions {
  centralDbName?: string;
}

export interface RegisterHouseholdReport {
  householdId: string;
  dbName: string;
  created: boolean;
}

export interface CopyAccountsReport {
  users: number;
  accounts: number;
  memberships: number;
  accountsCreated: number;
  membershipsCreated: number;
  equal: boolean;
}

export interface RoleSummary {
  firstName: string;
  role: 'titular' | 'conjuge';
}

export interface VerifyBackfillReport {
  equal: boolean;
  users: number;
  accounts: number;
  memberships: number;
  roles: RoleSummary[];
}

export interface BackfillCentralReport {
  household: RegisterHouseholdReport;
  accounts: CopyAccountsReport;
}

interface Fingerprint {
  count: number;
  digest: string;
}

/** Erro emitido pela própria lógica do backfill (mensagem já segura, sem e-mail, hash, segredo nem nome). */
export class BackfillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackfillError';
  }
}

const open = (url: string) => postgres(url, { max: 1, onnotice: () => {} });

/** Confere o papel exato conectado (e que não é superusuário). */
async function assertRole(tx: postgres.TransactionSql, expectedRole: string): Promise<void> {
  const [ctx] = await tx.unsafe<{ user: string; is_superuser: boolean }[]>(
    `SELECT current_user AS user, current_setting('is_superuser') = 'on' AS is_superuser`,
  );
  if (ctx?.is_superuser || ctx?.user !== expectedRole) {
    throw new BackfillError(`Este passo roda apenas como ${expectedRole} (nunca superusuário).`);
  }
}

/** Lê `current_database()` na conexão da Família e valida nome (C4) e que não é o próprio banco central. */
async function readFamilyDbName(tx: postgres.TransactionSql, centralDbName: string): Promise<string> {
  const [ctx] = await tx.unsafe<{ db_name: string }[]>('SELECT current_database() AS db_name');
  const dbName = ctx?.db_name ?? '';
  try {
    assertDatabaseName(dbName);
  } catch {
    throw new BackfillError('Nome do banco da Família fora do padrão permitido. Nada foi gravado.');
  }
  if (dbName === centralDbName) {
    throw new BackfillError('Conexão da Família apontou para o banco central. Nada foi gravado.');
  }
  return dbName;
}

/** A1: recusa antes de qualquer escrita quando `backfill_closed` existe em `central_meta`. */
async function assertBackfillOpen(tx: postgres.TransactionSql): Promise<void> {
  const [mark] = await tx.unsafe<{ n: number }[]>(
    'SELECT count(*)::int AS n FROM central_meta WHERE key = $1',
    [BACKFILL_CLOSED_KEY],
  );
  if ((mark?.n ?? 0) > 0) {
    throw new BackfillError('Cópia fechada (marca backfill_closed presente no central). Nada foi alterado.');
  }
}

/** Expressão das colunas de login com `email` normalizado em minúsculas na origem (`users`). */
function loginSelectList(alias: string, lowerEmail: boolean): string {
  return LOGIN_COLUMNS.map((c) =>
    c === 'email' && lowerEmail ? `lower(${alias}.email) AS email` : `${alias}.${c}`,
  ).join(', ');
}

/** Contagem e sha256 linha a linha das colunas de login, ordenadas por `id`. Exige `TimeZone = 'UTC'`. */
async function loginFingerprint(
  tx: postgres.TransactionSql,
  from: string,
  alias: string,
  options: { lowerEmail: boolean; params?: readonly string[] },
): Promise<Fingerprint> {
  const cols = loginSelectList(alias, options.lowerEmail);
  const [row] = await tx.unsafe<Fingerprint[]>(
    `SELECT count(*)::int AS count,
            encode(sha256(convert_to(coalesce(string_agg(row_to_json(r)::text, E'\\n' ORDER BY r.id), ''), 'UTF8')), 'hex') AS digest
       FROM (SELECT ${cols} FROM ${from}) r`,
    [...(options.params ?? [])],
  );
  return row!;
}

/** Extrai apenas o primeiro nome (nunca sobrenome nem e-mail), para exibição no terminal do `--conferir`. */
export function extractFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first || '?';
}

/**
 * Passo 1 (A6, A7): roda como `finah_provisioner`.
 * Lê `current_database()` na conexão da Família, valida o nome (C4), checa a marca `backfill_closed`,
 * grava a Família 1 em `households` com `ON CONFLICT (id) DO NOTHING`, e releia a linha conferindo `db_name` e `status`.
 */
export async function registerHousehold(
  provisionerFamilyUrl: string,
  options: BackfillOptions = {},
): Promise<RegisterHouseholdReport> {
  const centralDbName = options.centralDbName ?? CENTRAL_DB;
  const family = open(provisionerFamilyUrl);
  const central = open(centralDatabaseUrl(provisionerFamilyUrl, centralDbName));
  try {
    // 1. Confere a marca antes de tudo (A1) e o papel no central.
    await central.begin('READ ONLY', async (tx) => {
      await assertRole(tx, ROLES.provisioner);
      await assertBackfillOpen(tx);
    });

    // 2. Lê `db_name` na conexão da Família (nunca na do central) e valida com regex/nomes reservados (C4).
    const dbName = await family.begin('READ ONLY', async (tx) => {
      await assertRole(tx, ROLES.provisioner);
      return readFamilyDbName(tx, centralDbName);
    });

    // 3. Registra no central com ON CONFLICT (id) DO NOTHING e releia para conferir db_name e status.
    return await central.begin(async (tx) => {
      await assertRole(tx, ROLES.provisioner);
      await assertBackfillOpen(tx);

      const inserted = await tx.unsafe(
        `INSERT INTO households (id, db_name, status)
         VALUES ($1::uuid, $2, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [FOUNDING_HOUSEHOLD_ID, dbName],
      );

      const [hh] = await tx.unsafe<{ id: string; db_name: string; status: string }[]>(
        `SELECT id, db_name, status FROM households WHERE id = $1::uuid`,
        [FOUNDING_HOUSEHOLD_ID],
      );
      if (!hh || hh.db_name !== dbName || hh.status !== 'active') {
        throw new BackfillError(
          'Linha da Família 1 no central difere do esperado (db_name ou status). Passo 2 não deve rodar.',
        );
      }

      return {
        householdId: hh.id,
        dbName: hh.db_name,
        created: inserted.count === 1,
      };
    });
  } finally {
    await Promise.all([central.end({ timeout: 5 }), family.end({ timeout: 5 })]);
  }
}

/**
 * Passo 2 (A1–A7): roda como `finah_app`.
 * Lê `users` na Família (1 ou 2 usuários, sem e-mail repetido ignorando caixa, sem `created_at` empatado) e grava
 * `accounts` e `memberships` numa transação só no central com `ON CONFLICT DO NOTHING`.
 */
export async function copyAccounts(
  appFamilyUrl: string,
  options: BackfillOptions = {},
): Promise<CopyAccountsReport> {
  const centralDbName = options.centralDbName ?? CENTRAL_DB;
  const family = open(appFamilyUrl);
  const central = open(centralDatabaseUrl(appFamilyUrl, centralDbName));
  try {
    // 1. Confere a marca antes de tudo (A1) sem nem ler `users`.
    await central.begin('READ ONLY', async (tx) => {
      await assertRole(tx, ROLES.app);
      await assertBackfillOpen(tx);
    });

    // 2. Lê e valida `users` na Família (somente leitura, snapshot consistente).
    const { dbName, rowsJson, titularId, source } = await family.begin(
      'ISOLATION LEVEL REPEATABLE READ READ ONLY',
      async (tx) => {
        await assertRole(tx, ROLES.app);
        await tx.unsafe(`SET LOCAL TimeZone = 'UTC'`);
        const familyDb = await readFamilyDbName(tx, centralDbName);

        const [check] = await tx.unsafe<{ total: number; repeated: number; distinct_created: number }[]>(
          `SELECT count(*)::int AS total,
                  (count(*) - count(DISTINCT lower(email)))::int AS repeated,
                  count(DISTINCT created_at)::int AS distinct_created
             FROM users`,
        );
        const total = check?.total ?? 0;
        if (total === 0 || total > 2) {
          throw new BackfillError(
            `Quantidade de usuários em users fora do esperado (encontrado: ${total}; esperado: 1 ou 2). Nada foi gravado.`,
          );
        }
        if ((check?.repeated ?? 0) > 0) {
          throw new BackfillError('E-mail repetido em users (ignorando maiúsculas). Nada foi gravado.');
        }
        if (check?.distinct_created !== total) {
          throw new BackfillError(
            'Datas de criação (created_at) empatadas em users: não é possível definir titular e cônjuge. Nada foi gravado.',
          );
        }

        const [oldest] = await tx.unsafe<{ id: string }[]>(
          'SELECT id FROM users ORDER BY created_at ASC LIMIT 1',
        );
        const cols = loginSelectList('u', true);
        const [payload] = await tx.unsafe<{ rows: string }[]>(
          `SELECT coalesce(json_agg(r ORDER BY r.created_at ASC), '[]')::text AS rows
             FROM (SELECT ${cols} FROM users u) r`,
        );

        return {
          dbName: familyDb,
          rowsJson: payload!.rows,
          titularId: oldest!.id,
          source: await loginFingerprint(tx, 'users', 'users', { lowerEmail: true }),
        };
      },
    );

    // 3. Grava `accounts` e `memberships` numa transação única no central.
    return await central.begin(async (tx) => {
      await assertRole(tx, ROLES.app);
      await tx.unsafe(`SET LOCAL TimeZone = 'UTC'`);
      await assertBackfillOpen(tx);

      const [hh] = await tx.unsafe<{ id: string; db_name: string; status: string }[]>(
        `SELECT id, db_name, status FROM households WHERE db_name = $1`,
        [dbName],
      );
      if (!hh || hh.db_name !== dbName || hh.status !== 'active') {
        throw new BackfillError(
          'Família deste banco não está registrada e ativa no central. Execute o passo 1 antes. Nada foi gravado.',
        );
      }

      const rows = `json_populate_recordset(NULL::public.accounts, $1::text::json)`;

      // A3: mesmo e-mail já pertencendo a outro id aborta tudo sem gravar nada.
      const [taken] = await tx.unsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM accounts a JOIN ${rows} u ON a.email = u.email AND a.id <> u.id`,
        [rowsJson],
      );
      if ((taken?.n ?? 0) > 0) {
        throw new BackfillError(
          `${taken!.n} e-mail(s) já usados por outra conta no central. Nada foi gravado.`,
        );
      }

      const cols = LOGIN_COLUMNS.join(', ');
      // A2: ON CONFLICT (id) DO NOTHING — nunca sobrescreve hash, 2FA nem session_version.
      const accounts = await tx.unsafe(
        `INSERT INTO accounts (${cols})
         SELECT ${cols} FROM ${rows}
         ON CONFLICT (id) DO NOTHING`,
        [rowsJson],
      );

      // A7: papel fixo no código — mais antigo = titular, outro = conjuge; exatamente 1 vínculo por conta.
      const roleExpr = `(CASE WHEN u.id = $3::uuid THEN 'titular' ELSE 'conjuge' END)::membership_role`;
      const memberships = await tx.unsafe(
        `INSERT INTO memberships (account_id, household_id, role, joined_at)
         SELECT u.id, $2::uuid, ${roleExpr}, u.created_at
           FROM ${rows} u
         ON CONFLICT (account_id) DO NOTHING`,
        [rowsJson, hh.id, titularId],
      );

      // Confere integridade dos vínculos: toda conta de `users` tem 1 vínculo ativo nesta Família, com o papel certo,
      // e a Família não tem vínculos extras nem papel duplicado.
      const [wrong] = await tx.unsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n
           FROM ${rows} u
           LEFT JOIN memberships m ON m.account_id = u.id
          WHERE m.household_id IS DISTINCT FROM $2::uuid
             OR m.left_at IS NOT NULL
             OR m.role IS DISTINCT FROM ${roleExpr}`,
        [rowsJson, hh.id, titularId],
      );
      const [familyMembers] = await tx.unsafe<{ total: number; titulares: number; conjuges: number }[]>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE role = 'titular')::int AS titulares,
                count(*) FILTER (WHERE role = 'conjuge')::int AS conjuges
           FROM memberships
          WHERE household_id = $1::uuid AND left_at IS NULL`,
        [hh.id],
      );
      if (
        (wrong?.n ?? 0) > 0 ||
        familyMembers?.total !== source.count ||
        familyMembers?.titulares !== 1 ||
        (familyMembers?.conjuges ?? 0) > 1
      ) {
        throw new BackfillError(
          'Vínculos inconsistentes no central (Família, papel ou contagem). Nada foi gravado.',
        );
      }

      const copied = await loginFingerprint(
        tx,
        'accounts a JOIN memberships m ON m.account_id = a.id AND m.household_id = $1::uuid AND m.left_at IS NULL',
        'a',
        { lowerEmail: false, params: [hh.id] },
      );

      return {
        users: source.count,
        accounts: copied.count,
        memberships: familyMembers.total,
        accountsCreated: accounts.count,
        membershipsCreated: memberships.count,
        equal: copied.count === source.count && copied.digest === source.digest,
      };
    });
  } finally {
    await Promise.all([central.end({ timeout: 5 }), family.end({ timeout: 5 })]);
  }
}

/**
 * Modo `--conferir` (somente leitura, roda como `finah_app`):
 * compara o conteúdo completo das colunas de login entre `users` e `accounts` (linha a linha via sha256),
 * verifica contagens e papéis (exatamente 1 titular e no máximo 1 cônjuge), e devolve `IGUAL` ou `DIFERENTE`
 * mais os papéis apenas com o primeiro nome.
 */
export async function verifyBackfill(
  appFamilyUrl: string,
  options: BackfillOptions = {},
): Promise<VerifyBackfillReport> {
  const centralDbName = options.centralDbName ?? CENTRAL_DB;
  const family = open(appFamilyUrl);
  const central = open(centralDatabaseUrl(appFamilyUrl, centralDbName));
  try {
    const familyState = await family.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx) => {
      await assertRole(tx, ROLES.app);
      await tx.unsafe(`SET LOCAL TimeZone = 'UTC'`);
      const dbName = await readFamilyDbName(tx, centralDbName);
      const source = await loginFingerprint(tx, 'users', 'users', { lowerEmail: true });
      const [check] = await tx.unsafe<{ total: number; repeated: number; distinct_created: number }[]>(
        `SELECT count(*)::int AS total,
                (count(*) - count(DISTINCT lower(email)))::int AS repeated,
                count(DISTINCT created_at)::int AS distinct_created
           FROM users`,
      );
      const rows = await tx.unsafe<{ id: string }[]>('SELECT id FROM users ORDER BY created_at ASC');
      const total = check?.total ?? 0;
      const valid =
        total >= 1 && total <= 2 && (check?.repeated ?? 0) === 0 && check?.distinct_created === total;
      const expectedRoles = new Map<string, 'titular' | 'conjuge'>();
      if (valid) {
        rows.forEach((r, idx) => expectedRoles.set(r.id, idx === 0 ? 'titular' : 'conjuge'));
      }
      return { dbName, source, valid, expectedRoles };
    });

    return await central.begin('READ ONLY', async (tx) => {
      await assertRole(tx, ROLES.app);
      await tx.unsafe(`SET LOCAL TimeZone = 'UTC'`);

      const [hh] = await tx.unsafe<{ id: string; db_name: string; status: string }[]>(
        `SELECT id, db_name, status FROM households WHERE db_name = $1`,
        [familyState.dbName],
      );
      if (!hh || hh.status !== 'active') {
        return {
          equal: false,
          users: familyState.source.count,
          accounts: 0,
          memberships: 0,
          roles: [],
        };
      }

      const copied = await loginFingerprint(
        tx,
        'accounts a JOIN memberships m ON m.account_id = a.id AND m.household_id = $1::uuid AND m.left_at IS NULL',
        'a',
        { lowerEmail: false, params: [hh.id] },
      );
      const members = await tx.unsafe<
        { account_id: string; name: string; status: string; role: 'titular' | 'conjuge' }[]
      >(
        `SELECT m.account_id, a.name, a.status, m.role
           FROM memberships m
           JOIN accounts a ON a.id = m.account_id
          WHERE m.household_id = $1::uuid AND m.left_at IS NULL
          ORDER BY m.joined_at ASC, m.account_id ASC`,
        [hh.id],
      );

      const titulares = members.filter((m) => m.role === 'titular').length;
      const conjuges = members.filter((m) => m.role === 'conjuge').length;
      const rolesMatch =
        familyState.valid &&
        members.length === familyState.source.count &&
        titulares === 1 &&
        conjuges <= 1 &&
        members.every((m) => m.status === 'active' && familyState.expectedRoles.get(m.account_id) === m.role);

      const equal =
        rolesMatch &&
        copied.count === familyState.source.count &&
        copied.digest === familyState.source.digest;

      return {
        equal,
        users: familyState.source.count,
        accounts: copied.count,
        memberships: members.length,
        roles: members.map((m) => ({ firstName: extractFirstName(m.name), role: m.role })),
      };
    });
  } finally {
    await Promise.all([central.end({ timeout: 5 }), family.end({ timeout: 5 })]);
  }
}

/** Executa os dois passos em ordem, cada um com sua própria credencial (útil em testes e orquestração). */
export async function backfillCentral(
  urls: { provisionerUrl: string; appUrl: string },
  options: BackfillOptions = {},
): Promise<BackfillCentralReport> {
  const household = await registerHousehold(urls.provisionerUrl, options);
  const accounts = await copyAccounts(urls.appUrl, options);
  return { household, accounts };
}

/** A4: erro para o log. Do Postgres, só código e tabela (nunca `detail` com valores); segredos da URL nunca vazam. */
export function describeBackfillError(err: unknown, secrets: readonly string[] = []): string {
  if (err instanceof postgres.PostgresError) {
    return `erro do Postgres ${err.code}${err.table_name ? ` na tabela ${err.table_name}` : ''}.`;
  }
  if (err instanceof BackfillError) {
    return err.message;
  }
  return sanitizeErrorMessage(err, secrets);
}

// Confere também o nome do arquivo de entrada (mesmo cuidado do central-setup.ts e roles.ts com o empacotamento).
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])backfill-central\.(ts|mjs)$/.test(entry);

if (isMain) {
  const mode = process.argv[2];
  const url = process.env.DATABASE_URL;
  if (mode !== 'household' && mode !== 'accounts' && mode !== '--conferir') {
    console.error('[backfill] uso: backfill-central (household | accounts | --conferir)');
    process.exit(64);
  }
  if (!url) {
    console.error('[backfill] DATABASE_URL não definida.');
    process.exit(1);
  }
  const password = URL.canParse(url) ? new URL(url).password : '';
  try {
    if (mode === 'household') {
      const r = await registerHousehold(url);
      console.log(
        `[backfill] passo 1 (household): ok (Família ${r.created ? 'registrada agora' : 'já registrada'}).`,
      );
    } else if (mode === 'accounts') {
      const r = await copyAccounts(url);
      console.log(
        `[backfill] passo 2 (accounts): ${r.equal ? 'IGUAL' : 'DIFERENTE'} (users: ${r.users}, accounts: ${r.accounts}, memberships: ${r.memberships}, novas: ${r.accountsCreated} contas, ${r.membershipsCreated} vínculos).`,
      );
    } else {
      const r = await verifyBackfill(url);
      console.log(
        `[backfill] ${r.equal ? 'IGUAL' : 'DIFERENTE'} (users: ${r.users}, accounts: ${r.accounts}, memberships: ${r.memberships})`,
      );
      if (r.roles.length > 0) {
        console.log(`[backfill] papéis: ${r.roles.map((x) => `${x.firstName} = ${x.role}`).join(', ')}`);
      }
      if (!r.equal) process.exitCode = 1;
    }
  } catch (err) {
    console.error(`[backfill] falhou: ${describeBackfillError(err, [password])}`);
    process.exitCode = 1;
  }
}
