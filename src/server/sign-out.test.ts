import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** As 6 saídas da conta apagam a escolha dos primeiros passos antes de encerrar a sessão (EDU-106). */
const calls: string[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({ delete: (name: string) => calls.push(`apaga ${name}`) }),
}));
vi.mock('@/auth', () => ({
  signOut: async ({ redirectTo }: { redirectTo: string }) => calls.push(`sai para ${redirectTo}`),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('qrcode', () => ({ default: {} }));
vi.mock('@/db/central-client', () => ({ getCentralDb: () => ({}) }));
vi.mock('@/server/auth/secret-box', () => ({ appKeys: () => ({}) }));
vi.mock('@/server/session', () => ({ requireCurrentUser: async () => ({ id: 'usuario-de-teste' }) }));
vi.mock('@/server/auth/account-security', () => ({
  changePassword: async () => undefined,
  changePasswordInput: { safeParse: (data: unknown) => ({ success: true, data }) },
  logoutEverywhere: async () => undefined,
}));

const { changePasswordAction, logoutAction, logoutEverywhereAction } =
  await import('@/app/(app)/ajustes/security-actions');
const { GET } = await import('@/app/sair/route');
const { maintenanceLogoutAction, signOutAction } = await import('@/app/sair/actions');

const EXPECTED = ['apaga finah-first-step', 'sai para /login'];

describe('sair da conta apaga o cookie dos primeiros passos', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('"Sair" dos Ajustes', async () => {
    await logoutAction();
    expect(calls).toEqual(EXPECTED);
  });

  it('"Sair de todos os aparelhos"', async () => {
    await logoutEverywhereAction();
    expect(calls).toEqual(EXPECTED);
  });

  it('troca de senha', async () => {
    await changePasswordAction(null, new FormData());
    expect(calls).toEqual(EXPECTED);
  });

  it('/sair (sessão que não vale mais)', async () => {
    await GET();
    expect(calls).toEqual(EXPECTED);
  });

  it('"Sair" da tela "Em manutenção"', async () => {
    await maintenanceLogoutAction();
    expect(calls).toEqual(EXPECTED);
  });

  it('"Sair" do cadastro', async () => {
    await signOutAction();
    expect(calls).toEqual(EXPECTED);
  });

  it('nenhuma outra parte do app chama o signOut direto', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.includes('.test.') ? [p] : [];
      });
    // A definição em src/auth.ts (limpa os tíquetes e chama o Auth.js) não conta: só chamadas.
    const callers = files('src').filter((f) =>
      /(?<!function\s+)\bsignOut\s*\(/.test(readFileSync(f, 'utf8')),
    );
    expect(callers).toEqual([join('src', 'server', 'sign-out.ts')]);
  });
});
