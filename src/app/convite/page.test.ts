import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signOutAction } from '@/app/sair/actions';
import InvitePage from './page';

vi.mock('@/app/sair/actions', () => ({ signOutAction: vi.fn() }));

const state = vi.hoisted(() => ({ user: null as { name: string } | null }));
vi.mock('@/server/session', () => ({ currentUser: async () => state.user }));
vi.mock('./actions', () => ({ acceptInviteAction: vi.fn() }));

const render = async () => renderToStaticMarkup(await InvitePage());

beforeEach(() => {
  state.user = null;
});

describe('/convite', () => {
  it('sem sessão válida, mostra o cadastro; a privacidade abre em outra aba e não apaga o formulário', async () => {
    const html = await render();
    expect(html).toContain('Criar sua conta');
    expect(html).toContain('id="email"');
    const privacy = html.match(/<a[^>]*href="\/privacy"[^>]*>/)?.[0];
    expect(privacy).toContain('target="_blank"');
    expect(privacy).toContain('rel="noopener noreferrer"');
    expect(html).toContain('(abre em nova aba)');
  });

  it('com sessão aberta, não mostra o cadastro nem encerra a sessão sozinha', async () => {
    state.user = { name: 'Pessoa Fictícia' };
    const html = await render();
    expect(html).toContain('Você já está conectado');
    expect(html).toContain('Pessoa Fictícia');
    expect(html).not.toContain('href="/sair"');
    expect(html).toMatch(/<form[^>]*><button[^>]*type="submit"[^>]*>Sair/);
    expect(html).not.toContain('id="email"');
    expect(signOutAction).not.toHaveBeenCalled();
  });
});
