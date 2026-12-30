import Link from 'next/link';
import { BrandMark } from '@/components/layout/logo';

/**
 * Moldura das telas de fora do app (DESIGN.md §8): uma folha só, sem sombra; a marca à esquerda, como no topo do app.
 * O "Finah" é o `h1`: o título de dentro da folha é `h2`.
 * `privacyInNewTab`: para telas com formulário longo, em que sair da página apagaria o que foi digitado.
 */
export function AuthFrame({
  label,
  privacyInNewTab = false,
  children,
}: {
  label: string;
  privacyInNewTab?: boolean;
  children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
      <div className="w-full max-w-sm space-y-6 py-8">
        <header className="flex items-center gap-3">
          <BrandMark className="size-10 shrink-0" />
          <div>
            <h1 className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">Finah</h1>
            <p className="text-sm text-muted-foreground">Contas e cartões da Família</p>
          </div>
        </header>
        <section aria-label={label} className="rounded-lg border bg-card p-4 sm:p-5">
          {children}
        </section>
        <p className="-mt-2">
          <Link
            href="/privacy"
            {...(privacyInNewTab && { target: '_blank', rel: 'noopener noreferrer' })}
            className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground hover:decoration-2"
          >
            Política de privacidade
            {privacyInNewTab && <span className="sr-only"> (abre em nova aba)</span>}
          </Link>
        </p>
      </div>
    </main>
  );
}
