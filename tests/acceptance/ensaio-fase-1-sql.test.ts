/**
 * O SQL do scripts/ensaio-fase-1.sh (EDU-89) conferido no esquema de verdade: os testes do script usam
 * `docker` de mentira, então uma coluna renomeada só apareceria no dia do ensaio.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { describe, expect, it } from 'vitest';
import { copyUsersToCentral, freshCentralDb, freshDb } from './helpers';

const SCRIPT = readFileSync(join(process.cwd(), 'scripts', 'ensaio-fase-1.sh'), 'utf8');
const HASH = 'a'.repeat(64);

/** Tira o SQL do script e desfaz o que o bash faria com ele. */
function sqlDoScript(inicio: string, fim: string) {
  const i = SCRIPT.indexOf(inicio);
  const f = SCRIPT.indexOf(fim, i);
  expect(i, `início não encontrado: ${inicio}`).toBeGreaterThan(-1);
  expect(f, `fim não encontrado: ${fim}`).toBeGreaterThan(-1);
  return SCRIPT.slice(i, f + fim.length)
    .replaceAll('$CUT_DATE', '2026-10-17')
    .replaceAll('$PASS_HASH', '$argon2id$teste')
    .replaceAll('$CODE_HASHES', `'${HASH}','${'b'.repeat(64)}'`)
    .replace(/\\([$"])/g, '$1');
}

async function comDados() {
  const { pg, db } = await freshDb();
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Um',
      SEED_USER1_EMAIL: 'um@example.com',
      SEED_USER1_PASSWORD: 'senha-do-usuario-um',
      SEED_USER2_NAME: 'Dois',
      SEED_USER2_EMAIL: 'dois@example.com',
      SEED_USER2_PASSWORD: 'senha-do-usuario-dois',
      SEED_OPENING_BALANCE: '5.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  return { pg, db };
}

describe('SQL do ensaio da fase 1 no esquema real', () => {
  it('troca os dados dos usuários, mede o retrato, faz o DML e encerra as sessões', async () => {
    const { pg } = await comDados();
    const linhas = async <T>(s: string) => (await pg.query<T>(s)).rows;

    // O seed cria os dois no mesmo instante: a consulta do empate tem que acusar.
    const empate = sqlDoScript('select count(*) - count(distinct created_at)', 'from public.users');
    expect(Object.values((await linhas<Record<string, number>>(empate))[0]!)).toEqual([1]);

    await pg.exec(sqlDoScript('update public.users u\n', 'where u.id = s.id;'));
    const users = await linhas<{ email: string; n: number }>(
      'select email, cardinality(recovery_code_hashes) as n from users order by email',
    );
    expect(users).toEqual([
      { email: 'ensaio-f1-1@finah.invalid', n: 2 },
      { email: 'ensaio-f1-2@finah.invalid', n: 2 },
    ]);

    const geraContagens = sqlDoScript('select format(', 'order by n.nspname, c.relname');
    const contar = async () => {
      const out: string[] = [];
      for (const r of await linhas<{ format: string }>(geraContagens))
        out.push(...Object.values((await linhas<Record<string, string>>(r.format))[0]!));
      return out;
    };
    const totais = sqlDoScript("select 'conta '", 'order by 1;');
    const antes = { contagens: await contar(), totais: await linhas(totais) };
    expect(antes.contagens).toContain('public.users 2');
    // A tabela de migrações do Drizzle muda entre versões: fica fora do retrato.
    expect(antes.contagens.filter((x) => x.startsWith('drizzle.'))).toEqual([]);
    expect(antes.totais.length).toBeGreaterThan(0);

    // O DML do passo 7 roda e não deixa rastro além da linha de auditoria (fora das contagens).
    await pg.exec(sqlDoScript('do \\$\\$', 'end \\$\\$;'));
    const semAuditoria = (l: string[]) => l.filter((x) => !x.startsWith('public.audit_log '));
    expect(semAuditoria(await contar())).toEqual(semAuditoria(antes.contagens));
    expect(await linhas(totais)).toEqual(antes.totais);

    // O salto das sessões (B5): +1000000 em todos os usuários, e o -1000000 do ensaio desfaz.
    const versoes = () =>
      linhas<{ session_version: number }>('select session_version from users order by id');
    const salto = (sinal: string) =>
      sqlDoScript('with u as (update public.users', 'select count(*) from u')
        .replaceAll('$3', sinal)
        .replaceAll('$SALTO', '1000000')
        .replace(/^"/, '');
    expect(SCRIPT).toContain('SALTO=1000000');
    const v0 = await versoes();
    const subiu = await linhas<{ count: number }>(salto('+'));
    expect(subiu).toEqual([{ count: 2 }]);
    expect(await versoes()).toEqual(v0.map((v) => ({ session_version: v.session_version + 1000000 })));
    await pg.exec(salto('-'));
    expect(await versoes()).toEqual(v0);
    await pg.close();
  });

  it('consultas e bloqueios no banco central', async () => {
    const { pg, db } = await comDados();
    await pg.exec(sqlDoScript('update public.users u\n', 'where u.id = s.id;'));
    const central = await freshCentralDb();
    await copyUsersToCentral(db, central.db);
    const exec = (inicio: string, fim: string) => central.pg.query(sqlDoScript(inicio, fim));

    expect((await exec('select count(*) from public.accounts', 'public.accounts')).rows).toEqual([
      { count: 2 },
    ]);
    expect((await exec('select count(*) from public.memberships', 'public.memberships')).rows).toEqual([
      { count: 2 },
    ]);
    await exec("select count(*) from public.central_meta where key = 'backfill_closed'", "'backfill_closed'");
    await exec(
      'select coalesce(sum(cardinality(recovery_code_hashes)), 0) from public.accounts',
      'public.accounts',
    );
    await exec('select md5(coalesce(', 'from public.accounts a');
    for (const alvo of ['accounts', 'households'])
      for (const status of ['blocked', 'active']) {
        const r = await exec(`update public.${alvo} set status = '${status}'`, ';');
        expect(r.affectedRows).toBe(1);
      }
    // Depois da cópia a Família fica sem versão do esquema; o migrate de novo grava (passo 3).
    const versionadas = 'select count(*) from public.households where status in';
    const naVersao = async () =>
      (await central.pg.query(sqlDoScript(versionadas, "schema_version = '$tag'").replace('$tag', '0001_x')))
        .rows;
    expect(await naVersao()).toEqual([{ count: 0 }]);
    await central.pg.query("update public.households set schema_version = '0001_x'");
    expect(await naVersao()).toEqual([{ count: 1 }]);
    // A pasta do backup da Família 1 sai deste id (passo 5).
    const familia = await exec('select id from public.households', 'public.households');
    expect(familia.rows).toHaveLength(1);
    // O aviso de versão da fase 1 (4h): sobe a versão das sessões no central.
    const bump = await exec('update public.accounts set session_version', ';');
    expect(bump.affectedRows).toBe(2);
    await central.pg.close();
    await pg.close();
  });

  it('4g distingue o titular sem credenciais locais e a conta principal na Família', async () => {
    const { pg } = await comDados();
    try {
      const { rows } = await pg.query<{ id: string }>('select id from public.users order by id limit 1');
      const id = rows[0]!.id;
      const titular = sqlDoScript(
        "select count(*) from public.users where id = '${ACCT_4G}'",
        'totp_secret is null',
      ).replace('${ACCT_4G}', id);
      const principal = sqlDoScript('select count(*) from public.bank_accounts', 'is_primary = true');
      const count = async (sql: string) => (await pg.query<{ count: number }>(sql)).rows[0]!.count;

      expect(await count(titular)).toBe(0);
      await pg.query(
        "update public.users set password_hash = 'login-no-central', totp_secret = null where id = $1",
        [id],
      );
      expect(await count(titular)).toBe(1);
      await pg.query("update public.users set totp_secret = 'teste' where id = $1", [id]);
      expect(await count(titular)).toBe(0);
      expect(await count(principal)).toBe(1);
      await pg.exec('update public.bank_accounts set is_primary = false');
      expect(await count(principal)).toBe(0);
    } finally {
      await pg.close();
    }
  });

  it('SQL do passo 4g no esquema central com as colunas da migração 0004', async () => {
    const central = await freshCentralDb();
    // Estrutura mínima acrescida pela migração 0004 do central (convites e criação da Família).
    await central.pg.exec(`
      ALTER TABLE public.households
        ADD COLUMN IF NOT EXISTS provision_failed_at timestamptz,
        ADD COLUMN IF NOT EXISTS provision_attempts integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS provision_last_try_at timestamptz;
      ALTER TABLE public.invites
        ADD COLUMN IF NOT EXISTS used_by_account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS signup_deleted_at timestamptz;
      CREATE TABLE IF NOT EXISTS public.provision_retries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id uuid NOT NULL REFERENCES public.households(id),
        requested_by_account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
        requested_by_admin_id uuid REFERENCES public.admin_users(id),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
    `);

    const sub = (sql: string, vars: Record<string, string>) =>
      Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(k, v), sql);

    const hex = 'a1b2c3d4e5f6';
    const acctSem2fa = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript('insert into public.accounts (email, name, password_hash, status)', 'returning id;'),
          {
            '${HEX_4G}': hex,
          },
        ),
      )
    ).rows[0]!.id;
    const invSem2fa = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript(
            'insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id)',
            'returning id;',
          ),
          { '${HEX_4G}': hex, '${ACCT_4G_SEM2FA}': acctSem2fa },
        ),
      )
    ).rows[0]!.id;

    const acct1 = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript(
            'insert into public.accounts (email, name, password_hash, totp_enabled_at, totp_secret, status)',
            'returning id;',
          ),
          { '${HEX_4G}': hex },
        ),
      )
    ).rows[0]!.id;
    const inv1 = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript("values (repeat('b', 52)", 'returning id;').replace(
            /^/,
            'insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id)\n',
          ),
          { '${HEX_4G}': hex, '${ACCT_4G}': acct1 },
        ),
      )
    ).rows[0]!.id;

    // Simula a Família criada pelo provisioner para conferir a consulta de ativação do 4g.
    const hh1 = (
      await central.pg.query<{ id: string }>(
        "insert into public.households (db_name, status, schema_version) values ('hh_a1b2c3d4e5f6', 'active', '0013_fase1') returning id",
      )
    ).rows[0]!.id;
    await central.pg.query(
      `insert into public.memberships (account_id, household_id, role) values ('${acct1}', '${hh1}', 'titular')`,
    );
    const ativada = await central.pg.query<Record<string, string>>(
      sub(sqlDoScript("select h.id || '|' || h.db_name", 'and m.left_at is null;'), { '${ACCT_4G}': acct1 }),
    );
    expect(Object.values(ativada.rows[0]!)[0]).toBe(`${hh1}|hh_a1b2c3d4e5f6|active|0013_fase1`);

    // Caso de recusa + repetição via provision_retries + limpeza.
    const acctBad = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript("values ('ensaio-4g-bad-", 'returning id;').replace(
            /^/,
            'insert into public.accounts (email, name, password_hash, totp_enabled_at, totp_secret, status)\n',
          ),
          { '${HEX_4G}': hex },
        ),
      )
    ).rows[0]!.id;
    const hhBad = (
      await central.pg.query<{ id: string }>(
        sqlDoScript(
          'insert into public.households (db_name, status, provision_attempts, provision_last_try_at)',
          'returning id;',
        ),
      )
    ).rows[0]!.id;
    const badMeta = await central.pg.query<{ elegivel: boolean }>(
      `select provision_last_try_at is not null and provision_last_try_at <= now() - interval '2 minutes' as elegivel from public.households where id = '${hhBad}'`,
    );
    expect(badMeta.rows).toEqual([{ elegivel: true }]);
    await central.pg.query(
      sub(sqlDoScript('insert into public.memberships (account_id, household_id, role)', "titular');"), {
        '${ACCT_4G_BAD}': acctBad,
        '${HH_4G_BAD}': hhBad,
      }),
    );
    const invBad = (
      await central.pg.query<{ id: string }>(
        sub(
          sqlDoScript("values (repeat('c', 52)", 'returning id;').replace(
            /^/,
            'insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id)\n',
          ),
          { '${HEX_4G}': hex, '${ACCT_4G_BAD}': acctBad },
        ),
      )
    ).rows[0]!.id;
    await central.pg.query(
      sub(sqlDoScript("update public.households set db_name = '${DB_4G_RETRY}'", ';'), {
        '${DB_4G_RETRY}': `hh_4gr_${hex}`,
        '${HH_4G_BAD}': hhBad,
      }),
    );
    await central.pg.query(
      sub(sqlDoScript('insert into public.provision_retries (household_id, requested_by_account_id)', ';'), {
        '${HH_4G_BAD}': hhBad,
        '${ACCT_4G_BAD}': acctBad,
      }),
    );
    const retryRow = await central.pg.query<Record<string, string>>(
      sub(sqlDoScript("select status || '|' || coalesce(provision_failed_at::text, '')", "'${HH_4G_BAD}'"), {
        '${HH_4G_BAD}': hhBad,
      }),
    );
    expect(Object.values(retryRow.rows[0]!)[0]).toBe('provisioning|');

    await central.pg.exec(
      sub(sqlDoScript('delete from public.provision_retries where household_id in', "'${ACCT_4G_BAD}');"), {
        '${HH_4G}': hh1,
        '${HH_4G_BAD}': hhBad,
        '${INV_4G}': inv1,
        '${INV_4G_SEM2FA}': invSem2fa,
        '${INV_4G_BAD}': invBad,
        '${ACCT_4G}': acct1,
        '${ACCT_4G_SEM2FA}': acctSem2fa,
        '${ACCT_4G_BAD}': acctBad,
      }),
    );
    expect(
      (await central.pg.query<{ c: number }>('select count(*)::int as c from public.households')).rows,
    ).toEqual([{ c: 0 }]);
    await central.pg.close();
  });
});
