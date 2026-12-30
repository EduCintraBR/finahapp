/** Ação do aceite do convite (EDU-104): ordem limite → validação → banco, token só no corpo e log sem dado pessoal. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newInviteToken } from '@/server/titular-invites';
import { acceptInviteAction } from './actions';

// Valores de teste fora das chaves `password`: o leitor de segredos do GitHub acusa qualquer texto ali.
const ONZE_LETRAS = 'a'.repeat(11);
const OUTRA = 'diferente';

const state = vi.hoisted(() => ({ ip: '', db: {} as object, dbUses: 0 }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-real-ip': state.ip }) }));
vi.mock('@/db/central-client', () => ({ getCentralDb: () => state.db }));

const { token } = newInviteToken();
const valid = {
  token,
  name: 'Pessoa Fictícia',
  email: 'pessoa@example.com',
  password: 'quatro tijolos azuis',
  passwordRepeat: 'quatro tijolos azuis',
};

function send(values: Partial<Record<keyof typeof valid, string>> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...valid, ...values })) fd.set(k, v);
  return acceptInviteAction(null, fd);
}

const select = (run: () => Promise<unknown[]>) => ({
  select: () => {
    state.dbUses++;
    return { from: () => ({ where: run }) };
  },
});

let logged: string[];
let n = 0;
beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', 'somente-teste');
  state.ip = `10.0.0.${++n}`;
  state.dbUses = 0;
  state.db = select(async () => []);
  logged = [];
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')));
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('validação por campo, antes do banco', () => {
  it.each([
    [{ token: ' ' }, { token: 'Cole o link ou o código do convite.' }],
    [{ name: '  ' }, { name: 'Informe o seu nome.' }],
    [{ email: 'pessoa@' }, { email: 'Informe um e-mail válido.' }],
    [
      { password: ONZE_LETRAS, passwordRepeat: ONZE_LETRAS },
      { password: 'A senha precisa de pelo menos 12 caracteres.' },
    ],
    [
      { password: 'MinhaSenha123', passwordRepeat: 'MinhaSenha123' },
      { password: 'Essa senha é muito comum. Escolha outra, como uma frase longa.' },
    ],
    [{ password: 'x'.repeat(201), passwordRepeat: 'x'.repeat(201) }, { password: 'Senha longa demais.' }],
    [{ passwordRepeat: 'quatro tijolos verdes' }, { passwordRepeat: 'As duas senhas não são iguais.' }],
    [
      { name: '', email: '', passwordRepeat: OUTRA },
      {
        name: 'Informe o seu nome.',
        email: 'Informe um e-mail válido.',
        passwordRepeat: 'As duas senhas não são iguais.',
      },
    ],
  ])('%j', async (values, fields) => {
    expect(await send(values)).toEqual({ ok: false, reason: 'fields', fields });
    expect(state.dbUses).toBe(0);
  });

  it('campo ausente ou arquivo no lugar do texto não quebra a ação', async () => {
    const fd = new FormData();
    fd.set('token', new File(['x'], 'x.txt'));
    expect(await acceptInviteAction(null, fd)).toMatchObject({ ok: false, reason: 'fields' });
    expect(state.dbUses).toBe(0);
  });
});

describe('limite de tentativas', () => {
  it('vem antes da validação e do banco; conta recusas do mesmo convite', async () => {
    const own = newInviteToken().token;
    for (let i = 0; i < 5; i++) expect(await send({ token: own })).toMatchObject({ reason: 'refused' });
    expect(state.dbUses).toBe(5);

    const limited = {
      ok: false,
      reason: 'rate_limited',
      error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
    };
    expect(await send({ token: own })).toEqual(limited);
    expect(await send({ token: own, name: '', password: '1' })).toEqual(limited);
    state.ip = '10.9.9.9';
    expect(await send({ token: own }), 'outro IP, mesmo convite').toEqual(limited);
    expect(state.dbUses).toBe(5);
  });

  it('20 recusas do mesmo IP param também os outros convites', async () => {
    for (let i = 0; i < 20; i++) await send({ token: newInviteToken().token });
    expect(await send({ token: newInviteToken().token })).toMatchObject({ reason: 'rate_limited' });
    expect(state.dbUses).toBe(20);
  });

  it('erro de campo não gasta tentativa', async () => {
    const own = newInviteToken().token;
    for (let i = 0; i < 8; i++) await send({ token: own, name: '' });
    expect(await send({ token: own })).toMatchObject({ reason: 'refused' });
  });
});

describe('token', () => {
  it('em consulta ou formato errado dá a mesma recusa, sem ir ao banco', async () => {
    const refused = await send({ token: newInviteToken().token });
    expect(state.dbUses).toBe(1);
    for (const pasted of [`https://app.example/convite?token=${token}`, 'código qualquer']) {
      expect(await send({ token: pasted })).toEqual(refused);
    }
    expect(state.dbUses).toBe(1);
  });

  it('erro inesperado do banco: log sem token, e-mail, nome ou senha, e resposta genérica', async () => {
    const secrets = [token, valid.email, valid.name, valid.password];
    state.db = select(() =>
      Promise.reject(
        Object.assign(new Error(`Failed query\nparams: ${secrets.join()}`), {
          name: 'DrizzleQueryError',
          cause: Object.assign(new Error(secrets.join()), { code: '08006', detail: secrets.join() }),
        }),
      ),
    );
    const response = await send();
    expect(response).toEqual({
      ok: false,
      reason: 'failed',
      error: 'Não foi possível criar a conta agora. Confira a internet e tente de novo.',
    });
    expect(logged).toEqual(['[convite] erro inesperado: DrizzleQueryError 08006']);
  });
});
