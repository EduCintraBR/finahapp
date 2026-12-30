import type postgres from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appOrigin, parseCommand, runInviteCli } from './convite';
import { createTitularInvite, listTitularInvites, revokeTitularInvite } from './invites';

vi.mock('./invites', () => ({
  TITULAR_INVITE_HOURS: 72,
  createTitularInvite: vi.fn(),
  listTitularInvites: vi.fn(),
  revokeTitularInvite: vi.fn(),
}));

const ID = '00000000-0000-4000-8000-000000000001';
const TOKEN = 'T'.repeat(43);
const SITE = 'https://app.example.com';

async function run(args: string[], role = { name: 'finah_provisioner', elevated: 'off' }) {
  const out: string[] = [];
  const err: string[] = [];
  const end = vi.fn(async () => {});
  const open = vi.fn(() => Object.assign(async () => [role], { end }) as unknown as postgres.Sql);
  const code = await runInviteCli(args, { open, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n'), open, end };
}

describe('comando de convite (EDU-253)', () => {
  beforeEach(() => vi.resetAllMocks());

  it('aceita só a origem do app em HTTPS', () => {
    expect(appOrigin(SITE)).toBe(SITE);
    expect(appOrigin(`${SITE}/`)).toBe(SITE);
    for (const bad of [
      'http://app.example.com',
      `${SITE}/convite`,
      `${SITE}/#${TOKEN}`,
      `${SITE}?a=1`,
      'https://a:b@app.example.com',
      'app.example.com',
      '',
    ]) {
      expect(appOrigin(bad), bad).toBeNull();
    }
  });

  it.each([
    [[]],
    [['criar']],
    [['criar', SITE, 'sobra']],
    [['listar', 'sobra']],
    [['revogar']],
    [['revogar', `${SITE}/convite#${TOKEN}`]],
    [['apagar', ID]],
  ])('uso errado %j: sai 64, sem abrir o banco nem repetir o que foi digitado', async (args) => {
    expect(parseCommand(args)).toBeNull();
    const r = await run(args);
    expect(r.code).toBe(64);
    expect(r.open).not.toHaveBeenCalled();
    expect(r.err).toContain('uso:');
    expect(r.out + r.err).not.toContain(TOKEN);
  });

  it('criar mostra o link uma vez, com o token só depois do #', async () => {
    vi.mocked(createTitularInvite).mockResolvedValue({
      id: ID,
      token: TOKEN,
      expiresAt: new Date('2027-01-02T15:00:00Z'),
      occupied: 3,
    });
    const r = await run(['criar', SITE]);
    expect(r.code).toBe(0);
    expect(r.out.split(TOKEN)).toHaveLength(2);
    expect(r.out).toContain(`${SITE}/convite#${TOKEN}`);
    expect(r.out).toContain('12:00');
    expect(r.out).toContain('Vagas ocupadas: 3 de 10.');
    expect(r.out).toContain(`revogar ${ID}`);
    expect(r.end).toHaveBeenCalledOnce();
  });

  it('criar sem vaga: sai 1 e não mostra link', async () => {
    vi.mocked(createTitularInvite).mockResolvedValue(null);
    const r = await run(['criar', SITE]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('as 10 vagas estão ocupadas');
    expect(r.out).not.toContain(SITE);
  });

  it('listar mostra a situação de cada convite e as vagas', async () => {
    const at = new Date('2027-01-02T15:00:00Z');
    vi.mocked(listTitularInvites).mockResolvedValue({
      occupied: 1,
      invites: [
        { id: ID, createdAt: at, expiresAt: at, state: 'open' },
        { id: ID, createdAt: at, expiresAt: at, state: 'awaiting_mfa' },
      ],
    });
    const r = await run(['listar']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Vagas ocupadas: 1 de 10.');
    expect(r.out).toMatch(/aberto\n.*usado: falta ligar o 2FA$/);

    vi.mocked(listTitularInvites).mockResolvedValue({ occupied: 0, invites: [] });
    expect((await run(['listar'])).out).toContain('Nenhum convite de titular.');
  });

  it('revogar: 0 quando revogou; 1 com a situação quando não dava mais', async () => {
    vi.mocked(revokeTitularInvite).mockResolvedValueOnce({ revoked: true });
    expect((await run(['revogar', ID.toUpperCase()])).code).toBe(0);
    expect(vi.mocked(revokeTitularInvite).mock.calls[0]![1]).toBe(ID);

    vi.mocked(revokeTitularInvite).mockResolvedValueOnce({ revoked: false, state: 'with_household' });
    const used = await run(['revogar', ID]);
    expect(used.code).toBe(1);
    expect(used.out).toContain('nada mudou. Situação do convite: usado: Família criada.');

    vi.mocked(revokeTitularInvite).mockResolvedValueOnce({ revoked: false, state: 'not_found' });
    expect((await run(['revogar', ID])).out).toContain('não encontrei');
  });

  it('falha do banco: só o código do erro, nunca a mensagem; fecha a conexão', async () => {
    vi.mocked(createTitularInvite).mockRejectedValue(
      Object.assign(new Error(`segredo ${TOKEN}`), { code: '55P03' }),
    );
    const r = await run(['criar', SITE]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('code=Error 55P03');
    expect(r.err).toContain('Use listar');
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(r.end).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'finah_app', elevated: 'off' },
    { name: 'finah_provisioner', elevated: 'on' },
  ])('papel errado (%j): recusa antes de qualquer ação', async (role) => {
    expect((await run(['criar', SITE], role)).code).toBe(1);
    expect(createTitularInvite).not.toHaveBeenCalled();
  });
});
