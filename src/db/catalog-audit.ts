/**
 * Conferência fechada do catálogo do Postgres (EDU-135), compartilhada entre o banco central e os bancos
 * das Famílias. Valida schemas, donos, ACLs explícitas (banco, schemas, tabelas, colunas, sequências,
 * funções, privilégios padrão e large objects), views, regras, extensões, objetos externos e gatilhos.
 */
import { ROLES, type SqlExecutor } from './roles';

export const CENTRAL_ALLOWED_SCHEMAS = ['public', 'drizzle', 'pgboss'] as const;
export const HOUSEHOLD_ALLOWED_SCHEMAS = ['public', 'drizzle', 'pgboss'] as const;

export const DEFAULT_ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set(['plpgsql']);

/** Gatilho esperado: função chamada e `tgtype` (bits do Postgres: 1 ROW, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE). */
export interface ExpectedTrigger {
  /** Assinatura `schema.nome(tipos)` da função do gatilho. */
  fn: string;
  tgtype: number;
  /** SHA-256 (hex) do corpo da função (`prosrc`). Mudança legítima atualiza o hash no mesmo PR. */
  bodySha256: string;
  /** Configuração da função (`proconfig`), como `search_path=...`. A ordem não importa. */
  config: readonly string[];
}

/**
 * Descrição comparada na conferência: função, tipo, ligado sempre (`O`), sem `WHEN`, sem lista de colunas, corpo e
 * configuração da função (EDU-140). A configuração vai ordenada, como a consulta do passo 7 monta.
 */
export function triggerDescriptor(t: ExpectedTrigger): string {
  const config = JSON.stringify([...t.config].sort());
  return `${t.fn} type=${t.tgtype} enabled=O when=no cols=0 body=${t.bodySha256} config=${config}`;
}

/** `proconfig` das travas do central: o esquema do catálogo e `pg_temp` por último (0001 e 0004). */
const GUARD_CONFIG = ['search_path=pg_catalog, pg_temp'] as const;

const BEFORE_ROW_INSERT = 1 | 2 | 4;
const BEFORE_ROW_UPDATE = 1 | 2 | 16;
const BEFORE_ROW_INSERT_UPDATE = 1 | 2 | 4 | 16;

/** Gatilhos de `drizzle-central/` (0001 e 0004), mapa exato `schema.tabela.gatilho` → gatilho esperado. */
export const CENTRAL_ALLOWED_TRIGGERS: ReadonlyMap<string, ExpectedTrigger> = new Map([
  [
    'public.accounts.accounts_guard',
    {
      fn: 'public.accounts_guard()',
      tgtype: BEFORE_ROW_INSERT_UPDATE,
      bodySha256: '7751fbb65026b93d704825abed7e8acc592a08f5fcf78203383c7db910b5669f',
      config: GUARD_CONFIG,
    },
  ],
  [
    'public.invites.invites_guard',
    {
      fn: 'public.invites_guard()',
      tgtype: BEFORE_ROW_INSERT,
      bodySha256: '6809305af713f1aa83363ea9428606306f1f967be1614b18dbb151c36726cd5a',
      config: GUARD_CONFIG,
    },
  ],
  [
    'public.deletion_requests.deletion_requests_guard',
    {
      fn: 'public.deletion_requests_guard()',
      tgtype: BEFORE_ROW_INSERT_UPDATE,
      bodySha256: 'a906616efccb987b3e7b81a8f1082bc3c0bf84b2b4ec594a930a641a7b1aa97d',
      config: GUARD_CONFIG,
    },
  ],
  [
    'public.invites.invites_update_guard',
    {
      fn: 'public.invites_update_guard()',
      tgtype: BEFORE_ROW_UPDATE,
      bodySha256: '6029309a84cb69da6f87c39154501ef5564f6a5893f07f3fdd0acb4a579bac27',
      config: GUARD_CONFIG,
    },
  ],
  [
    'public.provision_retries.provision_retries_guard',
    {
      fn: 'public.provision_retries_guard()',
      tgtype: BEFORE_ROW_INSERT,
      bodySha256: 'f54bd8e4e205e79191c1d5e61fe8f3a0365c52eb0253a723be33968e8a19850e',
      config: GUARD_CONFIG,
    },
  ],
]);

/**
 * Gatilhos de uma próxima migração do central, aceitos antes de existirem para que esta versão possa voltar ao ar depois
 * dela. Ausente passa; presente tem de ser idêntico. Vazio: os da EDU-104 já são obrigatórios (lista acima).
 */
export const CENTRAL_OPTIONAL_TRIGGERS: ReadonlyMap<string, ExpectedTrigger> = new Map();

export const HOUSEHOLD_ALLOWED_TRIGGERS: ReadonlyMap<string, ExpectedTrigger> = new Map();

export const CENTRAL_DEFAULT_ACL_GRANTS: ReadonlySet<string> = new Set<string>();

export const HOUSEHOLD_DEFAULT_ACL_GRANTS: ReadonlySet<string> = new Set([
  `${ROLES.provisioner}|public|r|${ROLES.app}|DELETE`,
  `${ROLES.provisioner}|public|r|${ROLES.app}|INSERT`,
  `${ROLES.provisioner}|public|r|${ROLES.app}|SELECT`,
  `${ROLES.provisioner}|public|r|${ROLES.app}|UPDATE`,
  `${ROLES.provisioner}|public|S|${ROLES.app}|SELECT`,
  `${ROLES.provisioner}|public|S|${ROLES.app}|USAGE`,
]);

export interface CatalogAuditSpec {
  /** Lista fechada de schemas de usuário permitidos no banco. */
  allowedSchemas: readonly string[];
  /** Dono esperado de cada schema e dos objetos nele contidos. */
  schemaOwners: Readonly<Record<string, string>>;
  /** Dono esperado de large objects, quando existirem. */
  largeObjectOwner: string;
  /** Privilégios esperados no banco (`pg_database.datacl`) para cada papel não-dono. */
  databaseGrants: Readonly<Record<string, readonly string[]>>;
  /** Privilégios esperados em cada schema (`pg_namespace.nspacl`) para papéis não-dono. */
  schemaGrants: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /**
   * Conjunto exato de privilégios não-dono em tabelas (`r`, `p`) e colunas (`attacl`).
   * Chaves no formato `schema.tabela|papel|PRIV` e `schema.tabela(coluna)|papel|PRIV`.
   */
  expectedTableAndColumnGrants: ReadonlySet<string>;
  /** Privilégios esperados em cada sequência (`relkind = 'S'`) por schema, para papéis não-dono. */
  sequenceGrantsBySchema: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Assinaturas (`schema.nome(tipos)` ou `nome(tipos)` para `public`) com `EXECUTE` permitido a `finah_app`. */
  appExecuteFunctions?: ReadonlySet<string>;
  /** Assinaturas `SECURITY DEFINER` revisadas (`schema.nome(tipos)` ou `nome(tipos)` para `public`). */
  securityDefinerFunctions: ReadonlySet<string>;
  /** Lista fechada de extensões permitidas em `pg_extension`. */
  allowedExtensions?: ReadonlySet<string>;
  /** Mapa exato dos gatilhos não-internos (`schema.tabela.gatilho` → função e tipo); ausente ou diferente reprova. */
  allowedTriggers: ReadonlyMap<string, ExpectedTrigger>;
  /** Gatilhos que podem faltar; quando existem, são conferidos como os de `allowedTriggers`. */
  optionalTriggers?: ReadonlyMap<string, ExpectedTrigger>;
  /** Entradas não-dono permitidas em `pg_default_acl` (`role|schema|objtype|grantee|PRIV`). */
  allowedDefaultAclGrants: ReadonlySet<string>;
}

export function tableGrantKey(schema: string, table: string, role: string, privilege: string): string {
  return `${schema}.${table}|${role}|${privilege}`;
}

export function columnGrantKey(
  schema: string,
  table: string,
  column: string,
  role: string,
  privilege: string,
): string {
  return `${schema}.${table}(${column})|${role}|${privilege}`;
}

export function normalizeFunctionSignature(signature: string): string {
  const paren = signature.indexOf('(');
  const namePart = paren === -1 ? signature : signature.slice(0, paren);
  return namePart.includes('.') ? signature : `public.${signature}`;
}

function normalizeSignatureSet(set: ReadonlySet<string> | undefined): Set<string> {
  const out = new Set<string>();
  if (!set) return out;
  for (const sig of set) out.add(normalizeFunctionSignature(sig));
  return out;
}

export function hasFixedSearchPath(config: readonly string[] | null | undefined): boolean {
  if (!config) return false;
  return config.some((entry) => entry.startsWith('search_path='));
}

function diffSets(actual: ReadonlySet<string>, expected: ReadonlySet<string>) {
  const unexpected: string[] = [];
  const missing: string[] = [];
  for (const item of actual) {
    if (!expected.has(item)) unexpected.push(item);
  }
  for (const item of expected) {
    if (!actual.has(item)) missing.push(item);
  }
  unexpected.sort();
  missing.sort();
  return { unexpected, missing };
}

function formatDiff(label: string, diff: { unexpected: string[]; missing: string[] }): string {
  const parts: string[] = [];
  if (diff.unexpected.length > 0) parts.push(`extras=[${diff.unexpected.join(', ')}]`);
  if (diff.missing.length > 0) parts.push(`ausentes=[${diff.missing.join(', ')}]`);
  return `${label}: ${parts.join('; ')}.`;
}

/**
 * Confere fechado o estado real do catálogo do Postgres no banco atual.
 * Lança erro na primeira divergência encontrada.
 */
export async function verifyDatabaseCatalog(tx: SqlExecutor, spec: CatalogAuditSpec): Promise<void> {
  const allowedSchemas = [...spec.allowedSchemas];
  const allowedSchemaSet = new Set(allowedSchemas);
  const allowedExtensions = spec.allowedExtensions ?? DEFAULT_ALLOWED_EXTENSIONS;
  const securityDefinerSet = normalizeSignatureSet(spec.securityDefinerFunctions);
  const appExecuteSet = normalizeSignatureSet(spec.appExecuteFunctions);

  // 1. Lista fechada de schemas.
  const schemas = await tx.unsafe<{ nspname: string; owner: string }[]>(
    `SELECT nspname, pg_get_userbyid(nspowner) AS owner
       FROM pg_namespace
      WHERE nspname NOT IN ('pg_catalog', 'information_schema')
        AND nspname NOT LIKE 'pg_toast%'
        AND nspname NOT LIKE 'pg_temp_%'
      ORDER BY nspname`,
  );
  const extraSchemas = schemas.map((s) => s.nspname).filter((name) => !allowedSchemaSet.has(name));
  if (extraSchemas.length > 0) {
    throw new Error(`Schemas fora da lista permitida: ${extraSchemas.join(', ')}.`);
  }

  // 2. Banco (`pg_database.datacl`): PUBLIC sem privilégios e papéis na lista exata.
  const [dbMeta] = await tx.unsafe<{ db_owner: string }[]>(
    `SELECT pg_get_userbyid(datdba) AS db_owner FROM pg_database WHERE datname = current_database()`,
  );
  const dbAclRows = await tx.unsafe<{ grantee: string; privilege_type: string }[]>(
    `SELECT COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') AS grantee,
            a.privilege_type
       FROM pg_database d
      CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
      WHERE d.datname = current_database()
        AND a.grantee <> d.datdba
      ORDER BY grantee, privilege_type`,
  );
  const actualDbGrants = new Set(dbAclRows.map((r) => `${r.grantee}|${r.privilege_type}`));
  const expectedDbGrants = new Set<string>();
  for (const [role, privs] of Object.entries(spec.databaseGrants)) {
    if (role === dbMeta?.db_owner) continue;
    for (const priv of privs) expectedDbGrants.add(`${role}|${priv}`);
  }
  const dbDiff = diffSets(actualDbGrants, expectedDbGrants);
  if (dbDiff.unexpected.length > 0 || dbDiff.missing.length > 0) {
    throw new Error(formatDiff('Privilégios do banco fora da lista esperada', dbDiff));
  }

  // 3. Extensões em lista fechada e nenhum FDW / servidor externo / user mapping (A3). A view `pg_user_mappings`
  //    (mesmas linhas de `pg_user_mapping`, `umid` = oid) é legível sem superusuário, como o `finah_provisioner`.
  const extensions = await tx.unsafe<{ extname: string }[]>(
    `SELECT extname FROM pg_extension ORDER BY extname`,
  );
  const badExtensions = extensions.map((e) => e.extname).filter((name) => !allowedExtensions.has(name));
  if (badExtensions.length > 0) {
    throw new Error(`Extensões fora da lista permitida: ${badExtensions.join(', ')}.`);
  }
  const foreignObjects = await tx.unsafe<{ item: string }[]>(
    `SELECT 'fdw:' || fdwname AS item FROM pg_foreign_data_wrapper
     UNION ALL
     SELECT 'server:' || srvname AS item FROM pg_foreign_server
     UNION ALL
     SELECT 'user_mapping:' || umid::text AS item FROM pg_user_mappings
     ORDER BY 1`,
  );
  if (foreignObjects.length > 0) {
    throw new Error(`Objetos externos não permitidos: ${foreignObjects.map((r) => r.item).join(', ')}.`);
  }

  // 4. Dono esperado dos schemas, relações, funções e tipos (A1).
  const badOwners: string[] = [];
  for (const s of schemas) {
    const expectedOwner = spec.schemaOwners[s.nspname];
    if (expectedOwner && s.owner !== expectedOwner) {
      badOwners.push(`schema:${s.nspname}(${s.owner})`);
    }
  }
  const classOwners = await tx.unsafe<{ nspname: string; relname: string; owner: string }[]>(
    `SELECT n.nspname, c.relname, pg_get_userbyid(c.relowner) AS owner
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
        )
      ORDER BY n.nspname, c.relname`,
    [allowedSchemas],
  );
  for (const c of classOwners) {
    if (c.owner !== spec.schemaOwners[c.nspname]) {
      badOwners.push(`class:${c.nspname}.${c.relname}(${c.owner})`);
    }
  }
  const procOwners = await tx.unsafe<{ nspname: string; sig: string; owner: string }[]>(
    `SELECT n.nspname,
            p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS sig,
            pg_get_userbyid(p.proowner) AS owner
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
        )
      ORDER BY n.nspname, sig`,
    [allowedSchemas],
  );
  for (const p of procOwners) {
    if (p.owner !== spec.schemaOwners[p.nspname]) {
      badOwners.push(`proc:${p.nspname}.${p.sig}(${p.owner})`);
    }
  }
  const typeOwners = await tx.unsafe<{ nspname: string; typname: string; owner: string }[]>(
    `SELECT n.nspname, t.typname, pg_get_userbyid(t.typowner) AS owner
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_type'::regclass
             AND d.objid IN (t.oid, NULLIF(t.typelem, 0::oid))
             AND d.deptype = 'e'
        )
      ORDER BY n.nspname, t.typname`,
    [allowedSchemas],
  );
  for (const t of typeOwners) {
    if (t.owner !== spec.schemaOwners[t.nspname]) {
      badOwners.push(`type:${t.nspname}.${t.typname}(${t.owner})`);
    }
  }
  if (badOwners.length > 0) {
    throw new Error(`Donos de objetos fora da lista esperada: ${badOwners.join(', ')}.`);
  }

  // 5. Views, views materializadas e tabelas externas falham fechado.
  const disallowedRelations = await tx.unsafe<{ nspname: string; relname: string; relkind: string }[]>(
    `SELECT n.nspname, c.relname, c.relkind::text AS relkind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind IN ('v', 'm', 'f')
      ORDER BY n.nspname, c.relname`,
    [allowedSchemas],
  );
  if (disallowedRelations.length > 0) {
    throw new Error(
      `Views ou tabelas externas fora da lista permitida: ${disallowedRelations.map((r) => `${r.nspname}.${r.relname}`).join(', ')}.`,
    );
  }

  // 6. Regras de reescrita (`pg_rewrite`) fora de view (A2).
  const rules = await tx.unsafe<{ nspname: string; relname: string; rulename: string }[]>(
    `SELECT n.nspname, c.relname, r.rulename
       FROM pg_rewrite r
       JOIN pg_class c ON c.oid = r.ev_class
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%'
        AND c.relkind NOT IN ('v', 'm')
      ORDER BY n.nspname, c.relname, r.rulename`,
  );
  if (rules.length > 0) {
    throw new Error(
      `Regras de reescrita não permitidas: ${rules.map((r) => `${r.nspname}.${r.relname}.${r.rulename}`).join(', ')}.`,
    );
  }

  // 7. Gatilhos não-internos: mapa exato (A6). Reprova a mais, ausente, desligado/réplica, função, corpo, configuração da
  // função, tipo, WHEN e colunas.
  const triggers = await tx.unsafe<{ trigger_id: string; descriptor: string }[]>(
    `SELECT n.nspname || '.' || c.relname || '.' || t.tgname AS trigger_id,
            fn.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
              || ' type=' || t.tgtype::int
              || ' enabled=' || t.tgenabled::text
              || ' when=' || CASE WHEN t.tgqual IS NULL THEN 'no' ELSE 'yes' END
              || ' cols=' || cardinality(t.tgattr::int2[])
              || ' body=' || encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex')
              || ' config=' || array_to_json(ARRAY(SELECT cfg FROM unnest(p.proconfig) AS cfg ORDER BY cfg COLLATE "C"))::text
              AS descriptor
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_proc p ON p.oid = t.tgfoid
       JOIN pg_namespace fn ON fn.oid = p.pronamespace
      WHERE NOT t.tgisinternal
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%'
      ORDER BY 1`,
  );
  const actualTriggers = new Map(triggers.map((t) => [t.trigger_id, t.descriptor]));
  const presentOptional = [...(spec.optionalTriggers ?? [])].filter(([id]) => actualTriggers.has(id));
  const expectedTriggers = new Map([...spec.allowedTriggers, ...presentOptional]);
  const badTriggers = triggers.map((t) => t.trigger_id).filter((id) => !expectedTriggers.has(id));
  if (badTriggers.length > 0) {
    throw new Error(`Gatilhos fora da lista permitida: ${badTriggers.join(', ')}.`);
  }
  const missingTriggers = [...expectedTriggers.keys()].filter((id) => !actualTriggers.has(id)).sort();
  if (missingTriggers.length > 0) {
    throw new Error(`Gatilhos esperados ausentes: ${missingTriggers.join(', ')}.`);
  }
  const changedTriggers = [...expectedTriggers]
    .filter(([id, expected]) => actualTriggers.get(id) !== triggerDescriptor(expected))
    .map(([id]) => `${id} (${actualTriggers.get(id)})`)
    .sort();
  if (changedTriggers.length > 0) {
    throw new Error(`Gatilhos diferentes do esperado: ${changedTriggers.join(', ')}.`);
  }

  // 8. `pg_namespace.nspacl`: exato nos schemas permitidos.
  const schemaAclRows = await tx.unsafe<{ nspname: string; grantee: string; privilege_type: string }[]>(
    `SELECT n.nspname,
            COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') AS grantee,
            a.privilege_type
       FROM pg_namespace n
      CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
      WHERE n.nspname = ANY($1::text[])
        AND a.grantee <> n.nspowner
      ORDER BY n.nspname, grantee, privilege_type`,
    [allowedSchemas],
  );
  const actualSchemaGrants = new Set(
    schemaAclRows.map((r) => `${r.nspname}|${r.grantee}|${r.privilege_type}`),
  );
  const expectedSchemaGrants = new Set<string>();
  for (const [schema, roles] of Object.entries(spec.schemaGrants)) {
    for (const [role, privs] of Object.entries(roles)) {
      for (const priv of privs) expectedSchemaGrants.add(`${schema}|${role}|${priv}`);
    }
  }
  const schemaDiff = diffSets(actualSchemaGrants, expectedSchemaGrants);
  if (schemaDiff.unexpected.length > 0 || schemaDiff.missing.length > 0) {
    throw new Error(formatDiff('Privilégios de schema fora da lista esperada', schemaDiff));
  }

  // 9. `pg_class.relacl` (tabelas e outras relações) e `pg_attribute.attacl` (colunas).
  const tableAndColRows = await tx.unsafe<{ entry: string }[]>(
    `SELECT n.nspname || '.' || c.relname || '|' ||
            COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' ||
            a.privilege_type AS entry
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind IN ('r', 'p')
        AND a.grantee <> c.relowner
     UNION ALL
     SELECT n.nspname || '.' || c.relname || '(' || att.attname || ')|' ||
            COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' ||
            a.privilege_type AS entry
       FROM pg_attribute att
       JOIN pg_class c ON c.oid = att.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE n.nspname = ANY($1::text[])
        AND NOT att.attisdropped
        AND a.grantee <> c.relowner
     ORDER BY 1`,
    [allowedSchemas],
  );
  const actualTableAndCol = new Set(tableAndColRows.map((r) => r.entry));
  const tableDiff = diffSets(actualTableAndCol, spec.expectedTableAndColumnGrants);
  if (tableDiff.unexpected.length > 0 || tableDiff.missing.length > 0) {
    throw new Error(formatDiff('Privilégios de tabelas ou colunas fora da lista esperada', tableDiff));
  }

  const otherClassAcl = await tx.unsafe<{ entry: string }[]>(
    `SELECT n.nspname || '.' || c.relname || '|' ||
            COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' ||
            a.privilege_type AS entry
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind NOT IN ('r', 'p', 'S')
        AND a.grantee <> c.relowner
      ORDER BY 1`,
    [allowedSchemas],
  );
  if (otherClassAcl.length > 0) {
    throw new Error(
      `Privilégios indevidos em outros objetos do catálogo: ${otherClassAcl.map((r) => r.entry).join(', ')}.`,
    );
  }

  // 10. Sequências (`relkind = 'S'`).
  const seqRows = await tx.unsafe<
    { nspname: string; relname: string; grantee: string | null; privilege_type: string | null }[]
  >(
    `SELECT n.nspname,
            c.relname,
            CASE WHEN a.grantee IS NULL THEN NULL
                 ELSE COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC')
            END AS grantee,
            a.privilege_type
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('s', c.relowner))) a
         ON a.grantee <> c.relowner
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind = 'S'
      ORDER BY n.nspname, c.relname, grantee, privilege_type`,
    [allowedSchemas],
  );
  const actualSeqGrants = new Set<string>();
  const expectedSeqGrants = new Set<string>();
  const seenSeqs = new Set<string>();
  for (const r of seqRows) {
    const fq = `${r.nspname}.${r.relname}`;
    if (!seenSeqs.has(fq)) {
      seenSeqs.add(fq);
      const roleMap = spec.sequenceGrantsBySchema[r.nspname] ?? {};
      for (const [role, privs] of Object.entries(roleMap)) {
        for (const priv of privs) expectedSeqGrants.add(`${fq}|${role}|${priv}`);
      }
    }
    if (r.grantee !== null && r.privilege_type !== null) {
      actualSeqGrants.add(`${fq}|${r.grantee}|${r.privilege_type}`);
    }
  }
  const seqDiff = diffSets(actualSeqGrants, expectedSeqGrants);
  if (seqDiff.unexpected.length > 0 || seqDiff.missing.length > 0) {
    throw new Error(formatDiff('Privilégios de sequências fora da lista esperada', seqDiff));
  }

  // 11. Rotinas (`pg_proc`): `SECURITY DEFINER`, `search_path` fixo (A5) e `proacl` (nulo conta como aberto).
  const routines = await tx.unsafe<
    {
      signature: string;
      definer: boolean;
      config: string[] | null;
      owner: string;
      grants: string[];
    }[]
  >(
    `SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature,
            p.prosecdef AS definer,
            p.proconfig AS config,
            pg_get_userbyid(p.proowner) AS owner,
            COALESCE(
              array_agg(
                COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' || a.privilege_type
                ORDER BY a.grantee, a.privilege_type
              ) FILTER (WHERE a.grantee IS NOT NULL AND a.grantee <> p.proowner),
              ARRAY[]::text[]
            ) AS grants
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a ON true
      WHERE n.nspname = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
        )
      GROUP BY n.nspname, p.oid, p.proname, p.prosecdef, p.proconfig, p.proowner
      ORDER BY signature`,
    [allowedSchemas],
  );
  const unreviewedDefiner = routines.filter((r) => r.definer && !securityDefinerSet.has(r.signature));
  if (unreviewedDefiner.length > 0) {
    throw new Error(
      `Funções SECURITY DEFINER fora da lista revisada: ${unreviewedDefiner.map((r) => r.signature).join(', ')}.`,
    );
  }
  const definerWithoutSearchPath = routines.filter((r) => r.definer && !hasFixedSearchPath(r.config));
  if (definerWithoutSearchPath.length > 0) {
    throw new Error(
      `Funções SECURITY DEFINER sem search_path fixo: ${definerWithoutSearchPath.map((r) => r.signature).join(', ')}.`,
    );
  }
  const actualProcGrants = new Set<string>();
  const expectedProcGrants = new Set<string>();
  for (const r of routines) {
    for (const g of r.grants) actualProcGrants.add(`${r.signature}|${g}`);
    if (appExecuteSet.has(r.signature) && r.owner !== ROLES.app) {
      expectedProcGrants.add(`${r.signature}|${ROLES.app}|EXECUTE`);
    }
  }
  const procDiff = diffSets(actualProcGrants, expectedProcGrants);
  if (procDiff.unexpected.length > 0 || procDiff.missing.length > 0) {
    throw new Error(formatDiff('Privilégios de funções fora da lista esperada', procDiff));
  }

  // 12. Privilégios padrão (`pg_default_acl`), em qualquer papel e schema.
  const defaultAclRows = await tx.unsafe<{ entry: string }[]>(
    `SELECT pg_get_userbyid(d.defaclrole) || '|' ||
            COALESCE(n.nspname, '<global>') || '|' ||
            d.defaclobjtype::text || '|' ||
            COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' ||
            a.privilege_type AS entry
       FROM pg_default_acl d
       LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
      CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      WHERE a.grantee <> d.defaclrole
      ORDER BY 1`,
  );
  const badDefaultAcls = defaultAclRows
    .map((r) => r.entry)
    .filter((entry) => !spec.allowedDefaultAclGrants.has(entry));
  if (badDefaultAcls.length > 0) {
    throw new Error(`Privilégios padrão fora da lista permitida: ${badDefaultAcls.join(', ')}.`);
  }

  // 13. Large objects (`pg_largeobject_metadata`): dono esperado (A1) e sem privilégio para PUBLIC/não-dono.
  const largeObjects = await tx.unsafe<{ loid: string; owner: string; grants: string[] }[]>(
    `SELECT l.oid::text AS loid,
            pg_get_userbyid(l.lomowner) AS owner,
            COALESCE(
              array_agg(
                COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC') || '|' || a.privilege_type
                ORDER BY a.grantee, a.privilege_type
              ) FILTER (WHERE a.grantee IS NOT NULL AND a.grantee <> l.lomowner),
              ARRAY[]::text[]
            ) AS grants
       FROM pg_largeobject_metadata l
       LEFT JOIN LATERAL aclexplode(COALESCE(l.lomacl, acldefault('L', l.lomowner))) a ON true
      GROUP BY l.oid, l.lomowner
      ORDER BY l.oid`,
  );
  const badLargeObjects: string[] = [];
  for (const lo of largeObjects) {
    if (lo.owner !== spec.largeObjectOwner) {
      badLargeObjects.push(`lo:${lo.loid}(owner=${lo.owner})`);
    }
    for (const g of lo.grants) {
      badLargeObjects.push(`lo:${lo.loid}(${g})`);
    }
  }
  if (badLargeObjects.length > 0) {
    throw new Error(`Large objects fora da lista permitida: ${badLargeObjects.join(', ')}.`);
  }
}
