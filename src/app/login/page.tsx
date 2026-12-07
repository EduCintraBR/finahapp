import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandMark } from '@/components/layout/logo';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Entrar' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { callbackUrl } = await searchParams;
  const target = typeof callbackUrl === 'string' ? toPath(callbackUrl) : '/';

  return (
    // Concreto (DESIGN.md §8): uma folha só, sem sombra; a marca à esquerda, como no topo do app
    <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
      <div className="w-full max-w-sm space-y-6 py-8">
        <header className="flex items-center gap-3">
          <BrandMark className="size-10 shrink-0" />
          <div>
            <h1 className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">Finah</h1>
            <p className="text-sm text-muted-foreground">Controle financeiro do casal</p>
          </div>
        </header>
        <section aria-label="Entrar" className="rounded-lg border bg-card p-4 sm:p-5">
          <LoginForm callbackUrl={target} />
        </section>
        <p className="-mt-2">
          <Link
            href="/privacy"
            className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground hover:decoration-2"
          >
            Política de privacidade
          </Link>
        </p>
      </div>
    </main>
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
