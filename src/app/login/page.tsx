import type { Metadata } from 'next';
import { AuthFrame } from '@/components/auth/auth-frame';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Entrar' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { callbackUrl } = await searchParams;
  const target = typeof callbackUrl === 'string' ? toPath(callbackUrl) : '/';

  return (
    <AuthFrame label="Entrar">
      <LoginForm callbackUrl={target} />
    </AuthFrame>
  );
}

/** O Auth.js manda callbackUrl absoluto; guardamos só o caminho (nunca outro host). */
function toPath(url: string): string {
  try {
    const u = new URL(url, 'http://local');
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return '/';
  }
}
