import { householdStatus } from '@/db/central-schema';
import { appKeys, seal } from '@/server/auth/secret-box';
import { signTicket } from '@/server/auth/signup-ticket';
import { generateTotpSecret, totpCode, totpStep } from '@/server/auth/totp';
import { newInviteToken } from '@/server/titular-invites';
import {
  abrirPagina,
  type CasoAcao,
  chamarAcao,
  comparandoBancos,
  falhasDoSucesso,
  formularioCom,
  type Resposta,
  vestigios,
} from './arnes';
import { arquivarCartao } from './casos-cartoes';
import type { Fixtura, Mundo } from './familias';

/** Entrar, segurança da própria conta e sessão. Aqui quem muda é o central, e só na conta de quem pediu. */

const seguranca = (funcao: string) => `src/app/(app)/ajustes/security-actions.ts#${funcao}`;
const ENTRAR = 'src/app/login/actions.ts#login';

const codigoDe = (segredo: string) => totpCode(segredo, totpStep(Date.now()));
const SEM_FAMILIA =
  'a conta é a da sessão; e-mail, pessoa e Família de B vão a mais no pedido, como em toda ação';
const MUDA_A_CONTA = { muda: [], mudaNoCentral: ['account_audit', 'accounts'] };
const NOVA_SENHA = 'uma-senha-nova-e-longa';

const trocarSenha: CasoAcao = {
  acao: seguranca('changePasswordAction'),
  formulario: (f) => formularioCom({ current: f.acesso.senha, next: NOVA_SENHA, confirm: NOVA_SENHA }),
  semId: SEM_FAMILIA,
  semIdNoEsquema: 'senhas',
  destino: /^\/login$/,
  ...MUDA_A_CONTA,
};
const novosCodigos: CasoAcao = {
  acao: seguranca('regenerateRecoveryCodesAction'),
  formulario: (f) => formularioCom({ code: codigoDe(f.acesso.segredo) }),
  semId: SEM_FAMILIA,
  ...MUDA_A_CONTA,
};
const comecarTroca: CasoAcao = {
  nome: 'começar',
  acao: seguranca('changeAuthenticatorAction'),
  formulario: (f) => formularioCom({ code: codigoDe(f.acesso.segredo) }),
  semId: SEM_FAMILIA,
  semCampo: { stage: 'só na confirmação: ver o outro caso' },
  muda: [],
  mudaNoCentral: ['accounts'],
};
const confirmarTroca: CasoAcao = {
  nome: 'confirmar',
  acao: seguranca('changeAuthenticatorAction'),
  formulario: (f) => formularioCom({ stage: 'confirm', code: codigoDe(f.acesso.segredoNovo) }),
  semId: SEM_FAMILIA,
  ...MUDA_A_CONTA,
};
const SEM_SESSAO = 'quem entra é a conta do e-mail digitado';
const entrar: CasoAcao = {
  nome: 'senha e código',
  acao: ENTRAR,
  formulario: (f) =>
    formularioCom({
      email: f.email,
      password: f.acesso.senha,
      code: codigoDe(f.acesso.segredo),
      callbackUrl: '/cartoes',
    }),
  semId: SEM_SESSAO,
  destino: /^\/cartoes$/,
  muda: [],
  mudaNoCentral: ['accounts'],
};

const convite = newInviteToken();
const aceitarConvite: CasoAcao = {
  acao: 'src/app/convite/actions.ts#acceptInviteAction',
  preparo: ({ comoSuper }) =>
    comoSuper('central', async (sql) => {
      await sql`
        INSERT INTO invites (token_hash, kind, expires_at)
        VALUES (${convite.tokenHash}, 'titular', now() + interval '7 days')
      `;
    }),
  formulario: () =>
    formularioCom({
      token: convite.token,
      name: 'Titular Novo',
      email: 'titular-novo@exemplo.test',
      password: 'quatro tijolos azuis',
      passwordRepeat: 'quatro tijolos azuis',
    }),
  semId: 'a conta nasce do convite, sem Família',
  muda: [],
  mudaNoCentral: ['account_audit', 'accounts', 'invites'],
};

let verificacaoSegredo = '';
let verificacaoTiquete = '';
const confirmarVerificacao: CasoAcao = {
  acao: 'src/app/verificacao/actions.ts#confirmVerificationAction',
  preparo: ({ comoSuper }) =>
    comoSuper('central', async (sql) => {
      verificacaoSegredo = generateTotpSecret();
      const { tokenHash } = newInviteToken();
      const [conta] = await sql<{ id: string; session_version: number }[]>`
        INSERT INTO accounts (email, name, password_hash, totp_pending_secret)
        VALUES (
          ${`verif-${Date.now()}@exemplo.test`},
          'Titular Em Verificação',
          'hash-ficticio',
          ${seal(verificacaoSegredo, appKeys().key)}
        )
        RETURNING id, session_version
      `;
      await sql`
        INSERT INTO invites (token_hash, kind, expires_at, used_at, used_by_account_id)
        VALUES (${tokenHash}, 'titular', now() + interval '7 days', now(), ${conta!.id})
      `;
      verificacaoTiquete = signTicket('verify', {
        id: conta!.id,
        sessionVersion: conta!.session_version,
      });
    }),
  cookies: () => ({ 'finah-verify': verificacaoTiquete }),
  formulario: () => formularioCom({ code: codigoDe(verificacaoSegredo) }),
  semId: 'a conta vem só do tíquete de verificação, sem Família',
  muda: [],
  mudaNoCentral: ['account_audit', 'accounts'],
};

export const ACOES_DE_SEGURANCA: CasoAcao[] = [
  trocarSenha,
  {
    acao: seguranca('logoutEverywhereAction'),
    formulario: () => formularioCom({}),
    argumentos: () => [],
    semId: SEM_FAMILIA,
    destino: /^\/login$/,
    ...MUDA_A_CONTA,
  },
  novosCodigos,
  comecarTroca,
  confirmarTroca,
  {
    nome: 'só a senha',
    acao: ENTRAR,
    formulario: (f) => formularioCom({ email: f.email, password: f.acesso.senha }),
    semId: SEM_SESSAO,
    semCampo: { code: 'etapa seguinte: ver o outro caso' },
    muda: [],
  },
  entrar,
  aceitarConvite,
  confirmarVerificacao,
];

// ─────────── o que só B sabe não serve para A ───────────

type Campos = Record<string, string>;
/** `campos(dono)` monta o formulário de `para` com o segredo de `dono`: com o dono certo tem que dar certo. */
type SegredoTrocado = {
  nome: string;
  caso: CasoAcao;
  campos: (para: Fixtura, dono: Fixtura) => Campos;
};

export const SEGREDOS_TROCADOS: SegredoTrocado[] = [
  {
    nome: 'trocar a senha com a senha atual de B',
    caso: trocarSenha,
    campos: (_para, { acesso }) => ({ current: acesso.senha, next: NOVA_SENHA, confirm: NOVA_SENHA }),
  },
  {
    nome: 'novos códigos com o código do autenticador de B',
    caso: novosCodigos,
    campos: (_para, { acesso }) => ({ code: codigoDe(acesso.segredo) }),
  },
  {
    nome: 'novos códigos com o código de recuperação de B',
    caso: novosCodigos,
    campos: (_para, { acesso }) => ({ code: acesso.codigoDeRecuperacao }),
  },
  {
    nome: 'começar a troca com o código do autenticador de B',
    caso: comecarTroca,
    campos: (_para, { acesso }) => ({ code: codigoDe(acesso.segredo) }),
  },
  {
    nome: 'começar a troca com o código de recuperação de B',
    caso: comecarTroca,
    campos: (_para, { acesso }) => ({ code: acesso.codigoDeRecuperacao }),
  },
  {
    nome: 'confirmar a troca com o código do autenticador novo de B',
    caso: confirmarTroca,
    campos: (_para, { acesso }) => ({ stage: 'confirm', code: codigoDe(acesso.segredoNovo) }),
  },
  {
    nome: 'entrar com a senha de B',
    caso: entrar,
    campos: (para, dono) => ({
      email: para.email,
      password: dono.acesso.senha,
      code: codigoDe(para.acesso.segredo),
      callbackUrl: '/cartoes',
    }),
  },
  {
    nome: 'entrar com o código do autenticador de B',
    caso: entrar,
    campos: (para, dono) => ({
      email: para.email,
      password: para.acesso.senha,
      code: codigoDe(dono.acesso.segredo),
      callbackUrl: '/cartoes',
    }),
  },
  {
    nome: 'entrar com o código de recuperação de B',
    caso: entrar,
    campos: (para, dono) => ({
      email: para.email,
      password: para.acesso.senha,
      code: dono.acesso.codigoDeRecuperacao,
      callbackUrl: '/cartoes',
    }),
  },
];

/** A com o segredo de B é recusada e nada muda. O mesmo segredo funciona para B: a recusa não é por ele estar errado. */
export async function segredoDeBNaoServe(mundo: Mundo, { caso, campos }: SegredoTrocado): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  const chamar = (como: Fixtura, dono: Fixtura) =>
    chamarAcao(como, B, caso.acao, formularioCom(campos(como, dono)));
  const falhas = await comparandoBancos(mundo, {}, async () => {
    const resposta = await chamar(A, B);
    const { desfecho } = resposta;
    const recusou = desfecho.tipo === 'respondeu' && (desfecho.valor as { ok?: unknown }).ok === false;
    const texto = JSON.stringify(desfecho);
    return [
      ...vestigios(B, resposta).map((v) => `marcador de B em ${v}`),
      ...(recusou && !texto.includes('Não foi possível') ? [] : [`devia recusar: ${texto}`]),
    ];
  });
  falhas.push(...falhasDoSucesso(await chamar(B, B), caso.destino).map((f) => `com o segredo de B, B: ${f}`));
  await mundo.recriar('A'); // o central volta inteiro, com a conta de B
  return falhas;
}

// ─────────── sessão que não abre Família nenhuma ───────────

type SessaoBarrada = { nome: string; sql: (f: Fixtura) => string; aviso: string };
const EXPIROU = 'Sua sessão expirou. Entre de novo.';

/** Como o central fica em cada caso, e o que a ação responde. */
export const SESSOES_BARRADAS: SessaoBarrada[] = [
  {
    nome: 'conta bloqueada',
    sql: (f) => `UPDATE accounts SET status = 'blocked' WHERE id = '${f.ids.pessoa}'`,
    aviso: EXPIROU,
  },
  {
    nome: 'conta de saída',
    sql: (f) => `UPDATE accounts SET status = 'leaving' WHERE id = '${f.ids.pessoa}'`,
    aviso: EXPIROU,
  },
  {
    nome: 'sem vínculo',
    sql: (f) => `DELETE FROM memberships WHERE account_id = '${f.ids.pessoa}'`,
    aviso: EXPIROU,
  },
  {
    nome: 'vínculo encerrado',
    sql: (f) => `UPDATE memberships SET left_at = now() WHERE account_id = '${f.ids.pessoa}'`,
    aviso: EXPIROU,
  },
  {
    nome: 'versão antiga da sessão',
    sql: (f) => `UPDATE accounts SET session_version = 2 WHERE id = '${f.ids.pessoa}'`,
    aviso: EXPIROU,
  },
  ...householdStatus.enumValues
    .filter((status) => status !== 'active')
    .map((status) => ({
      nome: `Família "${status}"`,
      sql: (f: Fixtura) => `UPDATE households SET status = '${status}' WHERE id = '${f.ids.familia}'`,
      aviso: 'Família indisponível.',
    })),
  ...['NULL', `'0000_versao_antiga'`].map((versao) => ({
    nome: `Família em manutenção (versão do esquema ${versao})`,
    sql: (f: Fixtura) => `UPDATE households SET schema_version = ${versao} WHERE id = '${f.ids.familia}'`,
    aviso: 'Família em manutenção.',
  })),
];

/** Nem tela nem ação: sem dado de A, sem dado de B, e nada muda. O token segue apontando para a Família de B. */
export async function sessaoNaoAbre(mundo: Mundo, { sql, aviso }: SessaoBarrada): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  await mundo.comoSuper('central', (central) => central.unsafe(sql(A)));
  // O console é do servidor: lá o app anota o id da Família barrada, e só a de quem pediu pode aparecer.
  const semDado = (onde: string, resposta: Resposta) => [
    ...vestigios(A, { ...resposta, console: [] }).map((v) => `${onde}: marcador de A em ${v}`),
    ...vestigios(B, resposta).map((v) => `${onde}: marcador de B em ${v}`),
  ];
  const falhas = await comparandoBancos(mundo, {}, async () => {
    const achados: string[] = [];
    for (const arquivo of ['src/app/(app)/(inicio)/page.tsx', 'src/app/(app)/cartoes/page.tsx']) {
      const resposta = await abrirPagina(A, B, arquivo);
      achados.push(...semDado(arquivo, resposta));
      if (resposta.desfecho.tipo === 'respondeu') achados.push(`${arquivo}: abriu`);
    }
    const acao = await chamarAcao(A, B, arquivarCartao.acao, arquivarCartao.formulario(A));
    achados.push(...semDado('ação', acao));
    const texto = JSON.stringify(acao.desfecho);
    if (!texto.includes('"ok":false') || !texto.includes(aviso)) achados.push(`ação: ${texto}`);
    return achados;
  });
  await mundo.recriar('A');
  return falhas;
}
