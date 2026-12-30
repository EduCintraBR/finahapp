import { expect, it, vi } from 'vitest';
import { signOutAction } from './actions';

const { set, remove, endSession } = vi.hoisted(() => ({
  set: vi.fn(),
  remove: vi.fn(),
  endSession: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ set, delete: remove }) }));
vi.mock('next-auth', () => ({
  default: () => ({ signOut: endSession }),
  CredentialsSignin: class extends Error {},
}));
vi.mock('next-auth/providers/credentials', () => ({ default: vi.fn() }));

it('a saída voluntária limpa os dois caminhos antes de encerrar a sessão', async () => {
  await signOutAction();
  expect(set).toHaveBeenCalledTimes(2);
  for (const [name, path] of [
    ['finah-verify', '/verificacao'],
    ['finah-prepare', '/api/preparo'],
  ]) {
    expect(set).toHaveBeenCalledWith(name, '', {
      path,
      maxAge: 0,
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
    });
  }
  expect(remove).toHaveBeenCalledExactlyOnceWith('finah-first-step');
  expect(endSession).toHaveBeenCalledExactlyOnceWith({ redirectTo: '/login' });
  expect(set.mock.invocationCallOrder[1]).toBeLessThan(endSession.mock.invocationCallOrder[0]!);
});
