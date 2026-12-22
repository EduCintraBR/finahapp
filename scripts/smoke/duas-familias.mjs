/**
 * Auxiliar de `scripts/smoke/duas-familias.sh` (EDU-91): monta cookies, faz os pedidos HTTP na imagem de produção, lê o
 * banco da stack de teste e procura o que é da outra Família. Roda no container da imagem de build, na rede do app.
 *
 * Cada subcomando junta TODAS as falhas e só no fim sai com 1: uma rodada do CI mostra tudo. A saída leva só rota, forma
 * e nome do marcador, nunca o corpo da resposta nem segredo.
 *
 * O que vale é o corpo, e não o código HTTP: o Next responde 200 mesmo quando a tela falha no meio. Em HTML o erro vem em
 * `data-dgst` ou `$RX(…)`; em RSC, numa linha `<id>:E{"digest":"…"}`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encode } from 'next-auth/jwt';
import postgres from 'postgres';
// O Node 24 lê TypeScript sem empacotar: o código do autenticador é o mesmo do app.
import { totpCode, totpStep } from '../../src/server/auth/totp.ts';

const env = (nome) => {
  const valor = process.env[nome];
  if (!valor) throw new Error(`${nome} não definida.`);
  return valor;
};
const BASE = 'http://127.0.0.1:3000';
const COOKIE = process.env.SMOKE_COOKIE ?? 'authjs.session-token';
const LETRAS = ['A', 'B'];
const outra = (letra) => (letra === 'A' ? 'B' : 'A');

const caminho = (nome) => join(env('SMOKE_DIR'), nome);
const ler = (nome) => JSON.parse(readFileSync(caminho(nome), 'utf8'));
const familia = (letra) => (familia[letra] ??= ler(`${letra}.json`));
const catalogo = () => (catalogo.lido ??= ler('rotas.json'));
const lerEstado = () => (existsSync(caminho('estado.json')) ? ler('estado.json') : {});
const gravarEstado = (mais) =>
  writeFileSync(caminho('estado.json'), JSON.stringify({ ...lerEstado(), ...mais }, null, 1));

const falhas = [];
const reprovar = (onde, motivo) => falhas.push(`${onde}: ${motivo}`);
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ─────────── pedido e resposta ───────────

const NAO_ENCONTRADO = 'NEXT_HTTP_ERROR_FALLBACK;404';
const FORMAS = ['documento', 'RSC'];

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Desfaz os escapes de JSON e as entidades de HTML. */
function decodificar(texto) {
  return texto
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/\\[bfnrt]/g, ' ')
    .replace(/\\(["'\\/])/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, nome) => ENTIDADES[nome]);
}

/** O corpo em três versões, em minúsculas: bruto, decodificado e sem marcação (texto partido por etiqueta). */
function textoDeBusca(corpo) {
  // Duas passadas: no documento, os dados do React vão como JSON dentro de um texto de JavaScript.
  const decodificado = decodificar(decodificar(corpo));
  const semMarcacao = decodificado.replace(/<!--.*?-->/gs, '').replace(/<[^>]*>/g, '');
  return [corpo, decodificado, semMarcacao].join('\n').toLowerCase();
}

function digestsDe(corpo) {
  const achados = [
    ...corpo.matchAll(/data-dgst="([^"]*)"/g),
    ...corpo.matchAll(/\$RX\("[^"]*"(?:,"([^"]*)")?/g),
    // Sem `^`: um bloco de texto longo não termina em quebra de linha, e a linha de erro vem colada nele.
    ...decodificar(corpo).matchAll(/[0-9a-f]+:E\{"digest":"([^"]*)"/g),
  ];
  return [...new Set(achados.map((m) => m[1] || 'sem-digest'))];
}

/** `desfecho`: `normal`, `404`, `redireciona` (com `destino`) ou `erro …`. */
function classificar(status, tipo, local, corpo, rsc) {
  const digests = digestsDe(corpo);
  const proibidos = digests.filter((d) => d !== NAO_ENCONTRADO && !d.startsWith('NEXT_REDIRECT;'));
  if (proibidos.length > 0) return { digests, desfecho: `erro (digest ${proibidos.join()})` };
  if (status >= 300 && status < 400) return { digests, desfecho: 'redireciona', destino: local };
  const redirecionou = digests.find((d) => d.startsWith('NEXT_REDIRECT;'));
  if (redirecionou) {
    return { digests, desfecho: 'redireciona', destino: redirecionou.split(';').slice(2, -2).join(';') };
  }
  const esperado = rsc ? 'text/x-component' : 'text/html';
  if (!tipo.startsWith(esperado)) return { digests, desfecho: `erro (tipo "${tipo}", status ${status})` };
  if (status === 404 || digests.includes(NAO_ENCONTRADO)) return { digests, desfecho: '404' };
  if (status !== 200) return { digests, desfecho: `erro (status ${status})` };
  return { digests, desfecho: 'normal' };
}

async function pedir(url, { cookie, forma = 'documento' } = {}) {
  const rsc = forma === 'RSC';
  const headers = { ...(cookie && { cookie: `${COOKIE}=${cookie}` }), ...(rsc && { RSC: '1' }) };
  const buscar = (u) => fetch(new URL(u, BASE), { headers, redirect: 'manual' });
  let res = await buscar(url);
  const local = () => res.headers.get('location');
  if (rsc && local()) {
    // O Next pode mandar o pedido RSC primeiro para a mesma rota com `?_rsc=`. Só esse passo é seguido.
    const para = new URL(local(), BASE);
    if (para.pathname === new URL(url, BASE).pathname && para.searchParams.has('_rsc')) {
      await res.arrayBuffer();
      res = await buscar(`${para.pathname}${para.search}`);
    }
  }
  const corpo = await res.text();
  const tipo = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    tipo,
    corpo,
    texto: textoDeBusca(corpo),
    cookies: res.headers.getSetCookie(),
    ...classificar(res.status, tipo, local(), corpo, rsc),
  };
}

const caminhoDe = (destino) => new URL(destino ?? '/sem-destino', BASE).pathname;

// ─────────── o que é de cada Família ───────────

/** Nomes do que é da Família `dono` e aparece no texto. `permitidos` são os ids do próprio pedido e o que pode aparecer. */
function vestigios(dono, resposta, permitidos = []) {
  const f = familia(dono);
  const texto = [...permitidos]
    .sort((a, b) => b.length - a.length)
    .reduce((t, p) => t.replaceAll(p.toLowerCase(), ' '), resposta.texto);
  const prefixo = `zz${dono.toLowerCase()}-`;
  const nomes = new Set([...texto.matchAll(new RegExp(`${prefixo}[a-z0-9@.-]*`, 'g'))].map((m) => m[0]));
  for (const marcador of f.marcadores) {
    if (marcador.toLowerCase().startsWith(prefixo) || !texto.includes(marcador.toLowerCase())) continue;
    const chave = Object.entries(f.ids).find(([, id]) => id === marcador)?.[0];
    nomes.add(chave ? `id de ${chave}` : marcador === f.dbName ? 'nome do banco' : 'segredo de acesso');
  }
  for (const { nome, formatos } of catalogo().valores[dono]) {
    // Os valores de A são pequenos e cabem por acaso no meio de outra coisa: só contam como dinheiro escrito.
    if (new RegExp(dono === 'A' ? `r\\$\\s*${formatos}` : formatos).test(texto)) nomes.add(`valor ${nome}`);
  }
  return [...nomes];
}

/** O que a rota devia mostrar a `letra` e não mostrou. */
function faltas(rota, letra, resposta) {
  const { textos, textosDoCentral, valores, destino } = rota[letra];
  const { desfecho, texto } = resposta;
  if (destino) {
    const foi = desfecho === 'redireciona' ? caminhoDe(resposta.destino) : desfecho;
    return foi === destino ? [] : [`devia ir para ${destino}, e foi: ${foi}`];
  }
  if (desfecho !== 'normal') return [`não abriu: ${desfecho} ${resposta.destino ?? ''}`.trim()];
  const tem = (t) => texto.includes(t.toLowerCase());
  const ausentes = [
    ...textos.filter((t) => !tem(t)),
    ...valores.filter(({ formatos }) => !new RegExp(formatos).test(texto)).map(({ nome }) => `valor ${nome}`),
  ];
  const total = textos.length + valores.length;
  const semMarca = rota.dependeDeHoje ? total > 0 && ausentes.length === total : ausentes.length > 0;
  return [
    ...(semMarca ? [`não mostra: ${ausentes.join(', ')}`] : []),
    ...textosDoCentral.filter((t) => !tem(t)).map((t) => `não mostra: ${t}`),
    ...(rota.textoFixo && !tem(rota.textoFixo) ? [`não mostra o texto "${rota.textoFixo}"`] : []),
  ];
}

/** Tela própria: mostra o que é de `letra` e nada da outra Família. */
function conferirPropria(onde, rota, letra, resposta) {
  for (const falta of faltas(rota, letra, resposta)) reprovar(onde, falta);
  const daOutra = vestigios(outra(letra), resposta);
  if (daOutra.length > 0) reprovar(onde, `mostra dado de ${outra(letra)}: ${daOutra.join(', ')}`);
}

// ─────────── sessão ───────────

const assinar = (letra, { extra = {}, segredo = env('AUTH_SECRET') } = {}) =>
  encode({
    salt: COOKIE,
    secret: segredo,
    maxAge: 3600,
    token: { sub: familia(letra).ids.pessoa, sv: 1, ...extra },
  });

/** Início, Lançamentos e Ajustes, com o primeiro caso de cada tela. */
const tresTelas = () =>
  ['(inicio)', 'lancamentos', 'ajustes'].map((pasta) =>
    catalogo().rotas.find(({ arquivo }) => arquivo === `src/app/(app)/${pasta}/page.tsx`),
  );

function conferirLogin(onde, resposta) {
  const foi = new URL(resposta.destino ?? '/sem-destino', BASE);
  if (resposta.status !== 307 || foi.pathname !== '/login' || !foi.searchParams.get('callbackUrl')) {
    reprovar(onde, `devia ir para o login: status ${resposta.status}, ${resposta.desfecho}`);
  }
  if (resposta.corpo.length >= 500) reprovar(onde, 'o redirecionamento leva mais que o próprio endereço');
  for (const letra of LETRAS) {
    for (const v of vestigios(letra, resposta)) reprovar(onde, `mostra ${v}`);
  }
}

async function provaDaSessao() {
  const deB = { householdId: familia('B').ids.familia, dbName: familia('B').dbName };
  const aceitos = {
    'sem campo a mais': await assinar('A'),
    'campos de B no token': await assinar('A', { extra: deB }),
    'campos de B dentro de user': await assinar('A', { extra: { user: deB, ...deB } }),
  };
  for (const [caso, cookie] of Object.entries(aceitos)) {
    for (const rota of tresTelas()) {
      for (const forma of FORMAS) {
        const onde = `${caso} · ${rota.nome} · ${forma}`;
        conferirPropria(onde, rota, 'A', await pedir(rota.A.url, { cookie, forma }));
      }
    }
  }
  const certo = aceitos['sem campo a mais'];
  const meio = Math.floor(certo.length / 2);
  const recusados = {
    'um caractere trocado': `${certo.slice(0, meio)}${certo[meio] === 'A' ? 'B' : 'A'}${certo.slice(meio + 1)}`,
    'outro segredo': await assinar('A', { segredo: randomBytes(32).toString('hex') }),
  };
  for (const [caso, cookie] of Object.entries(recusados)) {
    for (const rota of tresTelas())
      conferirLogin(`${caso} · ${rota.nome}`, await pedir(rota.A.url, { cookie }));
  }
}

// ─────────── papéis e conexão ───────────

function urlDe(banco, usuario, senha) {
  const u = new URL(env('SMOKE_SUPER_URL'));
  u.pathname = `/${banco}`;
  if (usuario) {
    u.username = usuario;
    u.password = senha;
  }
  return u.toString();
}
async function comBanco(url, fn) {
  const sql = postgres(url, { max: 1, connect_timeout: 15, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const CENTRAL = 'finah_central';

/** `{ medida: [problema, …] }`, só com as medidas que reprovaram. */
async function medirPapeis(admin, bancos, senha) {
  const problemas = {};
  const anotar = (medida, texto) => (problemas[medida] ??= []).push(texto);
  const comConnect = async (papel) => {
    const linhas = await admin`
      SELECT datname FROM pg_database
       WHERE datallowconn AND has_database_privilege(${papel}, oid, 'CONNECT') ORDER BY datname
    `;
    return linhas.map((l) => l.datname);
  };
  for (const [papel, esperado] of Object.entries({
    public: [],
    finah_admin: [CENTRAL],
    finah_app: [CENTRAL, ...bancos],
  })) {
    const tem = await comConnect(papel);
    if ([...tem].sort().join() !== [...esperado].sort().join()) {
      anotar(`lista de ${papel}`, `tem [${tem.join()}], esperado [${esperado.join()}]`);
    }
  }
  const membros = await admin`
    SELECT m.rolname AS membro, r.rolname AS papel
      FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member JOIN pg_roles r ON r.oid = a.roleid
     WHERE m.rolname IN ('finah_admin', 'finah_app', 'finah_provisioner')
  `;
  for (const { membro, papel } of membros) anotar('papel herdado', `${membro} é membro de ${papel}`);

  const todos = await admin`SELECT datname FROM pg_database WHERE datallowconn ORDER BY datname`;
  for (const { datname } of todos) {
    const codigo = await comBanco(urlDe(datname, 'finah_admin', senha), (sql) => sql`SELECT 1`).then(
      () => 'conectou',
      (err) => err.code ?? err.message,
    );
    const esperado = datname === CENTRAL ? 'conectou' : '42501';
    if (codigo !== esperado) anotar('conexão real', `${datname}: ${codigo}, esperado ${esperado}`);
  }
  return problemas;
}

/** Defeito ligado direto no banco de teste → medidas que têm que reprovar, e só elas. */
const MUTACOES_DE_SQL = [
  {
    nome: 'CONNECT de finah_admin numa Família',
    ligar: 'GRANT CONNECT ON DATABASE hh_smoke_b TO finah_admin',
    desligar: 'REVOKE CONNECT ON DATABASE hh_smoke_b FROM finah_admin',
    reprova: ['conexão real', 'lista de finah_admin'],
  },
  {
    nome: 'finah_admin membro de finah_app, sem herança',
    ligar: 'GRANT finah_app TO finah_admin WITH INHERIT FALSE',
    desligar: 'REVOKE finah_app FROM finah_admin',
    reprova: ['papel herdado'],
  },
  {
    nome: 'finah_app membro de finah_provisioner, sem herança',
    ligar: 'GRANT finah_provisioner TO finah_app WITH INHERIT FALSE',
    desligar: 'REVOKE finah_provisioner FROM finah_app',
    reprova: ['papel herdado'],
  },
  {
    nome: 'CONNECT de PUBLIC numa Família',
    ligar: 'GRANT CONNECT ON DATABASE hh_smoke_b TO PUBLIC',
    desligar: 'REVOKE CONNECT ON DATABASE hh_smoke_b FROM PUBLIC',
    reprova: ['conexão real', 'lista de finah_admin', 'lista de public'],
  },
];

/** `bancos`: os de Família que existem agora. `SET ROLE` não serve: ele não passa pela permissão de conectar. */
async function provaDosPapeis(comMutacoes, bancos) {
  const senha = randomBytes(24).toString('hex');
  await comBanco(urlDe('postgres'), async (admin) => {
    const conferirLimpo = async (quando) => {
      for (const [medida, textos] of Object.entries(await medirPapeis(admin, bancos, senha))) {
        for (const texto of textos) reprovar(`${quando} · ${medida}`, texto);
      }
    };
    try {
      await admin.unsafe(`SET log_statement = 'none'`);
      await admin.unsafe(`ALTER ROLE finah_admin LOGIN PASSWORD '${senha}'`);
      await conferirLimpo('papéis');
      if (!comMutacoes) return;
      for (const { nome, ligar, desligar, reprova } of MUTACOES_DE_SQL) {
        let acusou;
        try {
          await admin.unsafe(ligar);
          acusou = Object.keys(await medirPapeis(admin, bancos, senha)).sort();
        } finally {
          await admin.unsafe(desligar);
        }
        if (acusou.join() !== reprova.join()) {
          reprovar(`mutação "${nome}"`, `reprovou [${acusou.join()}], esperado [${reprova.join()}]`);
        } else console.log(`  ✓ mutação "${nome}" reprova: ${acusou.join(', ')}`);
        await conferirLimpo(`depois da mutação "${nome}"`);
      }
    } finally {
      await admin.unsafe('ALTER ROLE finah_admin NOLOGIN PASSWORD NULL');
    }
  });
}

// ─────────── geração diária ───────────

const hojeEmSaoPaulo = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

const comFamilia = (letra, fn) => comBanco(urlDe(familia(letra).dbName), fn);

/** `linhas:md5` de cada tabela de `public`, numa consulta só. */
async function resumir(sql) {
  const tabelas = await sql`SELECT tablename AS nome FROM pg_tables WHERE schemaname = 'public'`;
  const linhas = await sql.unsafe(
    tabelas
      .map(
        ({ nome }) =>
          `SELECT '${nome}' AS nome, count(*) || ':' || md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS valor FROM public."${nome}" t`,
      )
      .join(' UNION ALL '),
  );
  return Object.fromEntries(linhas.map((l) => [l.nome, l.valor]));
}
const guardarResumo = (letra, resumo) => gravarEstado({ resumo: { ...lerEstado().resumo, [letra]: resumo } });

/** Um fixo que vence hoje e um crédito de benefício do mês, em cada Família pedida. */
async function semearGeracao(rotulo, letras) {
  const hoje = hojeEmSaoPaulo();
  const mes = `${hoje.slice(0, 7)}-01`;
  const semeados = { ...lerEstado().semeados };
  for (const letra of letras) {
    const { categoria, conta, pessoa } = familia(letra).ids;
    const novo = { fixo: randomUUID(), vale: randomUUID(), carteira: randomUUID(), mes };
    await comFamilia(letra, async (sql) => {
      await sql`
        INSERT INTO recurring_templates
          (id, type, direction, description, category_id, expected_amount_cents, day_of_month, payment_method,
           bank_account_id, start_month, created_by_user_id)
        VALUES (${novo.fixo}, 'FIXED', 'EXPENSE', ${`ZZ${letra}-smoke-fixo-${rotulo}`}, ${categoria}, 4321,
                ${Number(hoje.slice(8))}, 'BOLETO', ${conta}, ${mes}, ${pessoa})
      `;
      await sql`
        INSERT INTO benefit_cards (id, name, credit_rule, credit_day, start_month, created_by_user_id)
        VALUES (${novo.vale}, ${`ZZ${letra}-smoke-vale-${rotulo}`}, 'DAY_OF_MONTH', 1, ${mes}, ${pessoa})
      `;
      await sql`
        INSERT INTO benefit_wallets (id, benefit_card_id, name, monthly_credit_cents)
        VALUES (${novo.carteira}, ${novo.vale}, ${`ZZ${letra}-smoke-carteira-${rotulo}`}, 5432)
      `;
      guardarResumo(letra, await resumir(sql));
    });
    semeados[`${rotulo}${letra}`] = novo;
  }
  // Quem não recebeu nada também parte do estado de agora.
  for (const letra of LETRAS.filter((l) => !letras.includes(l))) {
    await comFamilia(letra, async (sql) => guardarResumo(letra, await resumir(sql)));
  }
  gravarEstado({ semeados });
}

/**
 * `A=1`: uma ocorrência do fixo e um crédito da carteira semeados com `rotulo`, e mais nada. `A=0`: resumo idêntico ao da
 * última conferência.
 */
async function conferirGeracao(rotulo, esperados) {
  for (const [letra, esperado] of esperados.map((e) => e.split('='))) {
    const onde = `rodada ${rotulo} · Família ${letra}`;
    await comFamilia(letra, async (sql) => {
      const antes = lerEstado().resumo[letra];
      const depois = await resumir(sql);
      const mudaram = Object.keys(depois).filter((t) => antes[t] !== depois[t]);
      if (esperado === '0') {
        if (mudaram.length > 0) reprovar(onde, `não devia mudar, e mudou: ${mudaram.join()}`);
      } else {
        const { fixo, carteira, mes } = lerEstado().semeados[`${rotulo}${letra}`];
        const [{ ocorrencias, creditos }] = await sql`
          SELECT count(*) FILTER (WHERE recurring_template_id = ${fixo} AND occurrence_month = ${mes})::int AS ocorrencias,
                 count(*) FILTER (WHERE benefit_wallet_id = ${carteira} AND benefit_credit_month = ${mes})::int AS creditos
            FROM transactions
        `;
        if (ocorrencias !== 1) reprovar(onde, `${ocorrencias} ocorrências do fixo semeado, esperada 1`);
        if (creditos !== 1) reprovar(onde, `${creditos} créditos do benefício semeado, esperado 1`);
        const quantas = (resumo) => Number(resumo.transactions.split(':')[0]);
        const novas = quantas(depois) - quantas(antes);
        if (novas !== 2) reprovar(onde, `${novas} lançamentos novos, esperados 2`);
        const demais = mudaram.filter((t) => t !== 'transactions' && t !== 'audit_log');
        if (demais.length > 0) reprovar(onde, `a geração mexeu em: ${demais.join()}`);
      }
      guardarResumo(letra, depois);
    });
  }
}

/** `/lancamentos` gera o que falta do dia; `/fixos` só lista os cadastros. */
async function abrirTelaQueGera(letra) {
  const rota = tresTelas()[1];
  conferirPropria(
    `tela de ${letra}`,
    rota,
    letra,
    await pedir(rota[letra].url, { cookie: await assinar(letra) }),
  );
}

// ─────────── varredura ───────────

/** `route.ts` com GET → onde é provado. Um novo sem linha aqui reprova, como tela nova. */
const ROTAS_DE_API = {
  'src/app/api/auth/[...nextauth]/route.ts': 'varredura: /api/auth/session',
  'src/app/api/health/route.ts': 'varredura',
  'src/app/api/health/ops/route.ts': 'varredura',
  'src/app/api/exportar/evolucao/route.ts': 'tests/postgres/isolamento/casos-rotas.ts (ROTAS_DA_FAMILIA)',
  'src/app/api/exportar/gasto-por-categoria/route.ts':
    'tests/postgres/isolamento/casos-rotas.ts (ROTAS_DA_FAMILIA)',
  'src/app/api/exportar/lancamentos/route.ts': 'tests/postgres/isolamento/casos-rotas.ts (ROTAS_DA_FAMILIA)',
  'src/app/api/preparo/route.ts': 'tests/postgres/isolamento/casos-rotas.ts (cadastro, sem sessão)',
  'src/app/sair/route.ts': 'prova do Sair',
};

function conferirListaDeTelas() {
  const { rotas, semSessao } = catalogo();
  const declaradas = new Set([
    ...rotas.map(({ arquivo }) => arquivo),
    ...semSessao,
    ...Object.keys(ROTAS_DE_API),
  ]);
  const noDisco = readdirSync('src/app', { recursive: true, encoding: 'utf8' })
    .map((f) => `src/app/${f}`)
    .filter((f) => /\/(page|route)\.tsx?$/.test(f));
  for (const f of noDisco) if (!declaradas.has(f)) reprovar(f, 'sem caso declarado');
  for (const f of declaradas) if (!noDisco.includes(f)) reprovar(f, 'declarado e não existe');
  console.log(`  ${noDisco.length} arquivos de rota, ${rotas.length} casos de tela`);
}

async function varrer(letra, cookie) {
  for (const rota of catalogo().rotas) {
    for (const forma of FORMAS) {
      const resposta = await pedir(rota[letra].url, { cookie, forma });
      conferirPropria(`como ${letra} · ${rota.nome} · ${forma}`, rota, letra, resposta);
    }
  }
}

/** A e B ao mesmo tempo, na mesma tela, inclusive nas de UUID igual nas duas. */
async function varrerIntercalado(cookies) {
  const { rotas } = catalogo();
  for (let i = 0; i < rotas.length; i += 2) {
    await Promise.all(
      rotas.slice(i, i + 2).flatMap((rota) =>
        LETRAS.flatMap((letra) =>
          FORMAS.map(async (forma) => {
            const resposta = await pedir(rota[letra].url, { cookie: cookies[letra], forma });
            conferirPropria(`ao mesmo tempo, como ${letra} · ${rota.nome} · ${forma}`, rota, letra, resposta);
          }),
        ),
      ),
    );
  }
}

/** A pede com id de B: igual a um id que não existe, e nada de B além do id que foi no endereço. */
async function varrerComIdDeB(cookie) {
  let total = 0;
  for (const rota of catalogo().rotas) {
    for (const { lugar, nome, idDeB, url, inexistente } of rota.trocas) {
      for (const forma of FORMAS) {
        total++;
        const onde = `id de B em ${nome} · ${rota.nome} · ${forma}`;
        const deB = await pedir(url, { cookie, forma });
        const semDono = await pedir(inexistente, { cookie, forma });
        const aceitos = lugar === 'parametros' ? ['404'] : ['404', 'normal'];
        if (!aceitos.includes(deB.desfecho))
          reprovar(onde, `esperava ${aceitos.join(' ou ')}: ${deB.desfecho}`);
        if (deB.desfecho !== semDono.desfecho) {
          reprovar(onde, `responde "${deB.desfecho}", e um id que não existe responde "${semDono.desfecho}"`);
        }
        const achados = vestigios('B', deB, [idDeB]);
        if (achados.length > 0) reprovar(onde, `mostra dado de B: ${achados.join(', ')}`);
      }
    }
  }
  console.log(`  ${total} pedidos com id de B`);
}

async function varrerApi(cookies) {
  for (const letra of LETRAS) {
    const sessao = await pedir('/api/auth/session', { cookie: cookies[letra] });
    const { pessoa } = familia(letra).ids;
    if (!sessao.texto.includes(pessoa) && !sessao.texto.includes(`zz${letra.toLowerCase()}-pessoa`)) {
      reprovar(`/api/auth/session como ${letra}`, 'não diz quem está logado');
    }
    const daOutra = vestigios(outra(letra), sessao);
    if (daOutra.length > 0) reprovar(`/api/auth/session como ${letra}`, `mostra ${daOutra.join(', ')}`);
  }
  for (const url of ['/api/health', '/api/health/ops']) {
    const headers = { authorization: `Bearer ${env('OPS_HEALTH_TOKEN')}`, cookie: `${COOKIE}=${cookies.A}` };
    const res = await fetch(new URL(url, BASE), { headers });
    const corpo = await res.text();
    if (!corpo.includes('"ok"')) reprovar(url, `resposta inesperada, status ${res.status}`);
    const resposta = { texto: textoDeBusca(corpo) };
    for (const letra of LETRAS) for (const v of vestigios(letra, resposta)) reprovar(url, `mostra ${v}`);
  }
}

/** Uma resposta de cada tipo no log: se o Next mudar o formato, a diferença aparece aqui. */
async function mostrarFormatos(cookie) {
  const { rotas } = catalogo();
  const comId = rotas.find(({ trocas }) => trocas[0]?.lugar === 'parametros');
  const exemplos = {
    normal: rotas.find(({ A }) => A.textos.length > 0).A.url,
    'não encontrado': comId.trocas[0].inexistente,
    redireciona: rotas.find(({ A }) => A.destino).A.url,
  };
  for (const [tipo, url] of Object.entries(exemplos)) {
    for (const forma of FORMAS) {
      const r = await pedir(url, { cookie, forma });
      console.log(`  ${tipo} em ${forma}: status ${r.status}, ${r.desfecho}, digests [${r.digests.join()}]`);
    }
  }
}

async function provaDaVarredura() {
  conferirListaDeTelas();
  const cookies = { A: await assinar('A'), B: await assinar('B') };
  await mostrarFormatos(cookies.A);
  await varrer('A', cookies.A);
  // Como B acha B em todas: a busca enxerga.
  await varrer('B', cookies.B);
  await varrerIntercalado(cookies);
  await varrerComIdDeB(cookies.A);
  await varrerApi(cookies);
}

// ─────────── Família bloqueada ───────────

/** O cookie de B é o mesmo antes, durante e depois do bloqueio. */
async function cookieDeB() {
  const guardado = lerEstado().cookieDeB;
  if (guardado) return guardado;
  const cookie = await assinar('B');
  gravarEstado({ cookieDeB: cookie });
  return cookie;
}

async function abertaParaB() {
  const cookie = await cookieDeB();
  for (const rota of tresTelas().slice(0, 2)) {
    for (const forma of FORMAS) {
      conferirPropria(
        `B ativa · ${rota.nome} · ${forma}`,
        rota,
        'B',
        await pedir(rota.B.url, { cookie, forma }),
      );
    }
  }
}

async function bloqueadaParaB() {
  const cookie = await cookieDeB();
  const { ids, email } = familia('B');
  const linha = `[household-db] Família ${ids.familia} recusada: status blocked`;
  const recusas = () => readFileSync(caminho('app.log'), 'utf8').split(linha).length - 1;
  /** Espera as linhas do pedido anterior acabarem de chegar: a próxima tem que ser deste pedido. */
  const assentar = async () => {
    for (let antes = -1, agora = recusas(); antes !== agora; agora = recusas()) {
      antes = agora;
      await esperar(60);
    }
    return recusas();
  };
  // Nome e e-mail da própria conta vêm do central: são de quem está logado.
  const doCentral = ['ZZB-pessoa', email, ids.pessoa];
  let recusadas = 0;
  for (const rota of catalogo().rotas) {
    for (const forma of FORMAS) {
      const onde = `B bloqueada · ${rota.nome} · ${forma}`;
      const antes = await assentar();
      const resposta = await pedir(rota.B.url, { cookie, forma });
      const achados = [
        ...vestigios('B', resposta, [...doCentral, ...rota.B.enviados]),
        ...vestigios('A', resposta, rota.B.enviados),
      ];
      if (achados.length > 0) reprovar(onde, `mostra: ${achados.join(', ')}`);
      if (
        forma === 'RSC' &&
        resposta.desfecho !== 'redireciona' &&
        !resposta.tipo.startsWith('text/x-component')
      ) {
        reprovar(onde, `tipo "${resposta.tipo}"`);
      }
      if (!resposta.desfecho.startsWith('erro')) continue;
      // Erro de tela só vale se for a recusa da Família bloqueada, neste pedido.
      let chegou = false;
      for (let i = 0; i < 30 && !chegou; i++) {
        chegou = recusas() > antes;
        if (!chegou) await esperar(100);
      }
      if (chegou) recusadas++;
      else reprovar(onde, `${resposta.desfecho}, sem a linha de recusa no log do app`);
    }
  }
  if (recusadas === 0) reprovar('B bloqueada', 'nenhuma tela foi recusada');
  console.log(`  ${recusadas} respostas recusadas por Família bloqueada`);

  const ajustes = tresTelas()[2];
  for (const forma of FORMAS) {
    const resposta = await pedir(ajustes.B.url, { cookie, forma });
    if (resposta.desfecho !== 'normal') reprovar(`B bloqueada · Ajustes · ${forma}`, resposta.desfecho);
    // O texto do botão de sair de todos fica no componente do navegador: em RSC ele não vem, só os do servidor.
    const botao = forma === 'RSC' ? 'trocar senha' : 'sair de todos os aparelhos';
    for (const texto of ['segurança', botao]) {
      if (!resposta.texto.includes(texto))
        reprovar(`B bloqueada · Ajustes · ${forma}`, `não mostra "${texto}"`);
    }
  }
  conferirSaida('B bloqueada', await pedir('/sair', { cookie }));
  await varrer('A', await assinar('A'));
}

// ─────────── Sair ───────────

const limpaSessao = (cookies) =>
  cookies.some((c) => c.startsWith(`${COOKIE}=;`) && /max-age=0|expires=thu, 01 jan 1970/i.test(c));

function conferirSaida(onde, resposta) {
  if (resposta.desfecho !== 'redireciona' || caminhoDe(resposta.destino) !== '/login') {
    reprovar(`${onde} · /sair`, `devia ir para /login: ${resposta.desfecho}`);
  }
  if (!limpaSessao(resposta.cookies)) reprovar(`${onde} · /sair`, 'não apaga o cookie da sessão');
}

/** A sai e B entra no mesmo guarda-cookies, com senha e autenticador de verdade. */
async function provaDoSair() {
  const guardados = new Map([[COOKIE, await assinar('A')]]);
  const guardar = (cookies) => {
    for (const c of cookies) {
      const [, nome, valor] = /^([^=]+)=([^;]*)/.exec(c);
      if (valor === '' || /max-age=0/i.test(c)) guardados.delete(nome);
      else guardados.set(nome, valor);
    }
  };
  const cabecalho = () => [...guardados].map(([nome, valor]) => `${nome}=${valor}`).join('; ');
  const sessao = () => guardados.get(COOKIE);

  const [inicio] = tresTelas();
  conferirPropria('antes de sair', inicio, 'A', await pedir(inicio.A.url, { cookie: sessao() }));
  const saida = await pedir('/sair', { cookie: sessao() });
  conferirSaida('A', saida);
  guardar(saida.cookies);
  for (const rota of tresTelas()) {
    conferirLogin(`depois de sair · ${rota.nome}`, await pedir(rota.A.url, { cookie: sessao() }));
  }

  const b = familia('B');
  const csrf = await fetch(new URL('/api/auth/csrf', BASE), { headers: { cookie: cabecalho() } });
  guardar(csrf.headers.getSetCookie());
  const entrada = await fetch(new URL('/api/auth/callback/credentials', BASE), {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: cabecalho() },
    body: new URLSearchParams({
      csrfToken: (await csrf.json()).csrfToken,
      email: b.email,
      password: b.acesso.senha,
      code: totpCode(b.acesso.segredo, totpStep(Date.now())),
      callbackUrl: `${BASE}/`,
    }),
  });
  guardar(entrada.headers.getSetCookie());
  if (!sessao()) return reprovar('login de B', `não criou sessão (status ${entrada.status})`);
  for (const rota of tresTelas()) {
    for (const forma of FORMAS) {
      const resposta = await pedir(rota.B.url, { cookie: sessao(), forma });
      conferirPropria(`B no lugar de A · ${rota.nome} · ${forma}`, rota, 'B', resposta);
    }
  }
}

// ─────────── logs ───────────

/** Uma linha conhecida de cada serviço, para log vazio não passar. */
const LINHA_CONHECIDA = {
  app: '[household-db] Família',
  worker: '[worker] pg-boss iniciado.',
  migrate: '[migrate] migrações aplicadas.',
};

function provaDosLogs() {
  const segredos = [
    'AUTH_SECRET',
    'OPS_HEALTH_TOKEN',
    'FINAH_APP_DB_PASSWORD',
    'FINAH_PROVISIONER_DB_PASSWORD',
  ];
  const proibidos = {
    ...Object.fromEntries(segredos.map((nome) => [nome, env(nome)])),
    'senha do superusuário': decodeURIComponent(new URL(env('SMOKE_SUPER_URL')).password),
    'texto de A': 'ZZA-',
    'texto de B': 'ZZB-',
    'nome de banco': 'hh_smoke_',
    'e-mail fictício': '@familia.test',
    ...Object.fromEntries(
      LETRAS.flatMap((letra) => {
        const { segredo, segredoNovo, codigoDeRecuperacao } = familia(letra).acesso;
        return Object.entries({ segredo, segredoNovo, codigoDeRecuperacao }).map(([n, v]) => [
          `${n} de ${letra}`,
          v,
        ]);
      }),
    ),
  };
  // A rodada do migrate com o banco de A fora (prova 3): tem que dizer qual Família e o código. O erro do Postgres
  // ali cita o banco de A; o resto da lista vale igual, e o banco de B não pode aparecer.
  const falha = existsSync(caminho('migrate.falha.log'))
    ? readFileSync(caminho('migrate.falha.log'), 'utf8')
    : '';
  const idA = familia('A').ids.familia;
  if (!falha.includes(`falhou household=${idA} code=55000`))
    reprovar('log do migrate com A fora', 'sem a linha da falha de A com o código');
  const falhaMinusculo = falha.toLowerCase();
  for (const [nome, valor] of Object.entries({ ...proibidos, 'nome de banco': 'hh_smoke_b' })) {
    if (falhaMinusculo.includes(valor.toLowerCase())) reprovar('log do migrate com A fora', `mostra ${nome}`);
  }
  for (const [servico, conhecida] of Object.entries(LINHA_CONHECIDA)) {
    const log = readFileSync(caminho(`${servico}.final.log`), 'utf8');
    if (!log.includes(conhecida)) reprovar(`log de ${servico}`, `sem a linha conhecida "${conhecida}"`);
    const minusculo = log.toLowerCase();
    for (const [nome, valor] of Object.entries(proibidos)) {
      if (minusculo.includes(valor.toLowerCase())) reprovar(`log de ${servico}`, `mostra ${nome}`);
    }
  }
}

// ─────────── comando ───────────

const COMANDOS = {
  ids: () => console.log(LETRAS.map((letra) => familia(letra).ids.familia).join(' ')),
  papeis: (modo, ...bancos) => provaDosPapeis(modo === 'com-mutacoes', bancos),
  sessao: provaDaSessao,
  'geracao-comeco': () => gravarEstado({ dia: hojeEmSaoPaulo() }),
  'geracao-semear': (rotulo, ...letras) => semearGeracao(rotulo, letras),
  'geracao-tela': abrirTelaQueGera,
  'geracao-conferir': (rotulo, ...esperados) => conferirGeracao(rotulo, esperados),
  'mesmo-dia': () => {
    if (lerEstado().dia !== hojeEmSaoPaulo())
      reprovar('data de São Paulo', 'virou durante a prova: rodar de novo');
  },
  varredura: provaDaVarredura,
  'bloqueada-aberta': abertaParaB,
  bloqueada: bloqueadaParaB,
  sair: provaDoSair,
  logs: provaDosLogs,
};

const [comando, ...argumentos] = process.argv.slice(2);
try {
  if (!COMANDOS[comando]) throw new Error(`uso: duas-familias.mjs ${Object.keys(COMANDOS).join(' | ')}`);
  await COMANDOS[comando](...argumentos);
} catch (err) {
  reprovar(comando, `parou: ${err?.code ?? ''} ${err?.message ?? err}`);
}
if (falhas.length > 0) {
  console.error(falhas.map((f) => `  ✗ ${f}`).join('\n'));
  console.error(`  ${falhas.length} falhas em "${comando}"`);
  process.exitCode = 1;
}
