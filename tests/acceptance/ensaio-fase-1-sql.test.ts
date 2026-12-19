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
  });
});
