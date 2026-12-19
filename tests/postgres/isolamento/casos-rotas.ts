import type { CasoRota } from './arnes';

/** Só para o teste: a rota exige 32 caracteres ou mais. */
export const TOKEN_DE_SAUDE = 'token-ficticio-da-prova-de-isolamento';

const saudeOperacional = 'src/app/api/health/ops/route.ts#GET';

export const ROTAS: (CasoRota & { nome: string })[] = [
  { nome: 'saúde', rota: 'src/app/api/health/route.ts#GET', responde: /"status":200.*ok.*true/ },
  { nome: 'saúde operacional sem token', rota: saudeOperacional, responde: /"status":401/ },
  {
    nome: 'saúde operacional com token',
    rota: saudeOperacional,
    cabecalhos: { authorization: `Bearer ${TOKEN_DE_SAUDE}` },
    // 503: no teste não há worker nem backup. O corpo com as partes prova que passou do token.
    responde: /"status":(?:200|503).*backup/,
  },
  {
    nome: 'preparo sem tíquete',
    rota: 'src/app/api/preparo/route.ts#GET',
    responde: /"status":401/,
  },
  {
    nome: 'preparo POST sem origem',
    rota: 'src/app/api/preparo/route.ts#POST',
    responde: /"status":403/,
  },
];

const SO_REPASSA = 'só repassa ao Auth.js; o login é provado em central-auth.test.ts e na EDU-91';

/** Rotas que não rodam → motivo. Outra dispensa precisa do OK do Arquiteto e da Cibersecurity. */
export const ROTAS_DISPENSADAS: Record<string, string> = {
  'src/app/api/auth/[...nextauth]/route.ts#GET': SO_REPASSA,
  'src/app/api/auth/[...nextauth]/route.ts#POST': SO_REPASSA,
  'src/app/sair/route.ts#GET': 'só chama signOut; a saída é da EDU-91',
};
