/**
 * Duas Famílias fictícias no banco da stack de teste, para `scripts/smoke/duas-familias.sh` (EDU-91). A semente e a lista
 * de telas são as da prova de isolamento (`tests/postgres/isolamento/`): aqui não há outra lista.
 *
 *   node dist/semear-duas.mjs familia A   cria o banco de A, preenche, registra no central e grava A.json
 *   node dist/semear-duas.mjs familia B   o mesmo para B
 *   node dist/semear-duas.mjs vazio       terceiro banco, só com a estrutura e os papéis
 *   node dist/semear-duas.mjs rotas       grava rotas.json: o que pedir e o que esperar de cada tela
 *
 * Nunca vai para a imagem de produção (ver `Dockerfile`), e se recusa a rodar com `NODE_ENV=production`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { CENTRAL_DB, createRestrictedDatabase } from '@/db/central';
import { applyRoles, ROLES, sanitizeErrorMessage } from '@/db/roles';
import type { CasoPagina } from '../../tests/postgres/isolamento/arnes';
import { PAGINAS, PAGINAS_DISPENSADAS } from '../../tests/postgres/isolamento/casos-paginas';
import {
  type Fixtura,
  formatosDoValor,
  ID_INEXISTENTE,
  type Letra,
  LETRAS,
  preencher,
  registrarNoCentral,
} from '../../tests/postgres/isolamento/semente';

const BANCO: Record<Letra, string> = { A: 'hh_smoke_a', B: 'hh_smoke_b' };
const BANCO_VAZIO = 'hh_smoke_c';

const env = (nome: string): string => {
  const valor = process.env[nome];
  if (!valor) throw new Error(`${nome} não definida.`);
  return valor;
};
const arquivo = (nome: string) => join(env('SMOKE_DIR'), nome);
const gravar = (nome: string, conteudo: unknown) =>
  writeFileSync(arquivo(nome), JSON.stringify(conteudo, null, 1));

function url(banco: string, usuario: string, senha: string): string {
  const u = new URL(env('SMOKE_SUPER_URL'));
  u.pathname = `/${banco}`;
  u.username = usuario;
  u.password = encodeURIComponent(senha);
  return u.toString();
}
const urlDoProvisionador = (banco: string) =>
  url(banco, ROLES.provisioner, env('FINAH_PROVISIONER_DB_PASSWORD'));

async function comoSuper<T>(banco: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const u = new URL(env('SMOKE_SUPER_URL'));
  u.pathname = `/${banco}`;
  return conectado(u.toString(), fn);
}
async function conectado<T>(endereco: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(endereco, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Banco de Família como em produção: criado e migrado pelo provisionador, com os papéis aplicados no fim. */
async function criarBanco(banco: string) {
  // O provisionador não entra no banco `postgres`: cria a partir do central, onde ele já entra.
  await conectado(urlDoProvisionador(CENTRAL_DB), (sql) => createRestrictedDatabase(sql, banco));
  await conectado(urlDoProvisionador(banco), (sql) => migrate(drizzle(sql), { migrationsFolder: 'drizzle' }));
  await comoSuper(banco, (sql) =>
    applyRoles(sql, {
      appPassword: env('FINAH_APP_DB_PASSWORD'),
      provisionerPassword: env('FINAH_PROVISIONER_DB_PASSWORD'),
    }),
  );
}

/** Última migração desta árvore: a Família com versão diferente da imagem entraria em manutenção. */
function versaoDoSchema(): string {
  const diario = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {
    entries: { tag: string }[];
  };
  return diario.entries.at(-1)!.tag;
}

async function semearFamilia(letra: Letra) {
  const banco = BANCO[letra];
  await criarBanco(banco);
  const urlDoApp = url(banco, ROLES.app, env('FINAH_APP_DB_PASSWORD'));
  const familia = await comoSuper(banco, (sql) => preencher(letra, banco, sql, urlDoApp));
  await comoSuper(CENTRAL_DB, async (sql) => {
    await registrarNoCentral(familia, sql);
    await sql`UPDATE households SET schema_version = ${versaoDoSchema()} WHERE id = ${familia.ids.familia}`;
  });
  gravar(`${letra}.json`, familia);
}

// ─────────── telas ───────────

/** Mês do conteúdo da semente: as telas com filtro de mês abrem nele. */
const MES = '2026-10';

/**
 * Telas que mudam com a data real, e não só com `?mes`. A semente é de outubro, então não dá para exigir todas as marcas
 * que a EDU-90 exige com o relógio parado: aqui vale pelo menos uma. As marcas da outra Família são sempre procuradas todas.
 */
const DEPENDEM_DE_HOJE = new Set(
  [
    '(inicio)',
    'beneficios/[id]',
    'cartoes',
    'cartoes/[id]',
    'casa',
    'casa/rodizio',
    'conta/conferencia',
    'lancamentos',
    'relatorios/projecao',
    'resumo/[tipo]',
    'resumo/previsto',
  ].map((caminho) => `src/app/(app)/${caminho}/page.tsx`),
);

/** Calculados com a data de hoje: ver `calcular` na semente. */
const CALCULADOS = new Set([
  'saldoAtual',
  'saiu',
  'aPagar',
  'previsto',
  'gastoMensal',
  'gastoBruto',
  'limiteDisponivel',
  'saldoDaCarteira',
]);

/** Tela sem dado da Família → texto que só ela mostra, para provar que abriu. */
const TEXTO_FIXO: Record<string, string> = {
  'src/app/(app)/beneficios/novo/page.tsx': 'Novo cartão de benefícios',
  'src/app/(app)/cartoes/novo/page.tsx': 'Novo cartão',
  'src/app/(app)/casa/mais/page.tsx': 'O que está acabando e o que falta para a meta',
  'src/app/(app)/categorias/nova/page.tsx': 'Nova categoria',
  'src/app/(app)/emprestimos/novo/page.tsx': 'Novo empréstimo',
  'src/app/(app)/mais/page.tsx': 'Teto do mês e limite por categoria, com alertas',
};

type Campos = Record<string, string>;

function endereco(caso: CasoPagina, parametros: Campos, consulta: Campos): string {
  const caminho = `/${caso.arquivo.replace('src/app/(app)/', '').replace(/\/?page\.tsx$/, '')}`
    .replace(/\/\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]/g, (_, nome: string) => {
      const valor = parametros[nome];
      if (!valor) throw new Error(`${caso.arquivo}: falta o valor de [${nome}].`);
      return valor;
    });
  return `${caminho || '/'}?${new URLSearchParams({ mes: MES, ...consulta })}`;
}

function rotaDe(caso: CasoPagina, familias: Record<Letra, Fixtura>) {
  const campos = (f: Fixtura, de: CasoPagina['parametros'] = {}): Campos =>
    Object.fromEntries(
      Object.entries(de).map(([nome, v]) => [nome, typeof v === 'string' ? f.ids[v] : v.fixo]),
    );
  const daFamilia = (letra: Letra) => {
    const f = familias[letra];
    const parametros = campos(f, caso.parametros);
    const consulta = campos(f, caso.consulta);
    return {
      url: endereco(caso, parametros, consulta),
      enviados: Object.values({ ...parametros, ...consulta }).filter((v) => Object.values(f.ids).includes(v)),
      textos: (caso.mostra ?? []).map((area) => `ZZ${letra}-${area}`),
      textosDoCentral: (caso.mostraDoCentral ?? []).map((area) => `ZZ${letra}-${area}`),
      valores: (caso.mostraValores ?? [])
        .filter((v) => !CALCULADOS.has(v))
        .map((v) => ({ nome: v, formatos: formatosDoValor(f.valores[v]).source })),
      destino: caso.redireciona?.(f),
    };
  };
  const { A, B } = familias;
  const trocas = (['parametros', 'consulta'] as const).flatMap((lugar) =>
    Object.entries(caso[lugar] ?? {}).flatMap(([nome, de]) => {
      if (typeof de !== 'string' || A.ids[de] === B.ids[de]) return [];
      const com = (id: string) => {
        const ids = { parametros: campos(A, caso.parametros), consulta: campos(A, caso.consulta) };
        ids[lugar][nome] = id;
        return endereco(caso, ids.parametros, ids.consulta);
      };
      return [{ lugar, nome, idDeB: B.ids[de], url: com(B.ids[de]), inexistente: com(ID_INEXISTENTE) }];
    }),
  );
  const rota = {
    nome: caso.nome ? `${caso.arquivo} (${caso.nome})` : caso.arquivo,
    arquivo: caso.arquivo,
    dependeDeHoje: DEPENDEM_DE_HOJE.has(caso.arquivo),
    semDado: caso.semDadoDaFamilia,
    textoFixo: TEXTO_FIXO[caso.arquivo],
    A: daFamilia('A'),
    B: daFamilia('B'),
    trocas,
  };
  const temMarca = rota.A.textos.length + rota.A.valores.length > 0;
  if (!temMarca && !rota.textoFixo && !rota.A.destino) {
    throw new Error(`${rota.nome}: sem marca da Família, precisa de um texto em TEXTO_FIXO.`);
  }
  return rota;
}

function gravarRotas() {
  const familias = Object.fromEntries(
    LETRAS.map((letra) => [letra, JSON.parse(readFileSync(arquivo(`${letra}.json`), 'utf8')) as Fixtura]),
  ) as Record<Letra, Fixtura>;
  const telas = PAGINAS.filter(({ arquivo: a }) => /^src\/app\/\(app\)\/.*page\.tsx$/.test(a));
  gravar('rotas.json', {
    inexistente: ID_INEXISTENTE,
    rotas: telas.map((caso) => rotaDe(caso, familias)),
    // Páginas fora do `(app)` abrem sem sessão: só precisam estar declaradas.
    semSessao: ['src/app/login/page.tsx', ...Object.keys(PAGINAS_DISPENSADAS)],
    valores: Object.fromEntries(
      LETRAS.map((letra) => [
        letra,
        Object.entries(familias[letra].valores).map(([nome, v]) => ({
          nome,
          formatos: formatosDoValor(v).source,
        })),
      ]),
    ),
  });
}

// ─────────── comando ───────────

try {
  const { NODE_ENV } = process.env;
  if (NODE_ENV !== 'development' && NODE_ENV !== 'test') {
    throw new Error('só roda com NODE_ENV=development ou NODE_ENV=test.');
  }
  const [comando, letra] = process.argv.slice(2);
  if (comando === 'familia' && (letra === 'A' || letra === 'B')) await semearFamilia(letra);
  else if (comando === 'vazio') await criarBanco(BANCO_VAZIO);
  else if (comando === 'rotas') gravarRotas();
  else throw new Error('uso: semear-duas.mjs familia A|B | vazio | rotas');
  console.log(`[semear-duas] ${[comando, letra].filter(Boolean).join(' ')}: ok`);
} catch (err) {
  const segredos = [process.env.FINAH_APP_DB_PASSWORD, process.env.FINAH_PROVISIONER_DB_PASSWORD];
  console.error(
    `[semear-duas] falhou: ${sanitizeErrorMessage(
      err,
      segredos.filter((s) => s !== undefined),
    )}`,
  );
  process.exitCode = 1;
}
