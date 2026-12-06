import type { Metadata } from 'next';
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
          {/* eslint-disable-next-line @next/next/no-img-element -- SVG estático pequeno */}
          <img src="/icon.svg" alt="" width={40} height={40} className="rounded-md" />
          <div>
            <h1 className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">Finah</h1>
            <p className="text-sm text-muted-foreground">Controle financeiro do casal</p>
          </div>
        </header>
        <section aria-label="Entrar" className="rounded-lg border bg-card p-4 sm:p-5">
          <LoginForm callbackUrl={target} />
        </section>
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
