import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandMark } from '@/components/layout/logo';
import { Button } from '@/components/ui/button';
import { PRIVACY_INTRO, PRIVACY_SECTIONS, PRIVACY_UPDATED_AT } from '@/content/privacy';

export const metadata: Metadata = {
  title: 'Privacidade',
  description: 'Quais dados o Finah guarda, onde ficam e quem pode ver.',
};

const updatedAt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeZone: 'UTC' }).format(
  new Date(PRIVACY_UPDATED_AT),
);

/** Corpo do texto: o conteúdo (src/content/privacy.tsx) só usa p, ul, li, strong e a. */
const PROSE =
  'space-y-4 text-base leading-[1.65] text-pretty [&_a]:font-medium [&_a]:break-words [&_a]:underline [&_a]:underline-offset-4 [&_a]:hover:decoration-2 [&_strong]:font-semibold [&_ul]:list-[square] [&_ul]:space-y-2 [&_ul]:pl-5 [&_ul]:marker:text-muted-foreground';

/**
 * Página pública (isPublicPath em src/auth.config.ts): não lê sessão nem banco. É renderizada a cada pedido, como as
 * outras, por causa do nonce do CSP que o layout raiz lê. "Voltar para o app" vai para o Início; sem sessão, o proxy leva
 * ao login. Sem prefetch: a página não pede sozinha nada que exija sessão.
 */
export default function PrivacyPage() {
  return (
    <>
      <header className="border-b px-gutter pt-safe print:hidden">
        <div className="mx-auto flex h-14 max-w-[32rem] items-center justify-between lg:max-w-[50rem]">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <span className="font-semibold tracking-[-0.01em]">Finah</span>
          </div>
          <Button asChild variant="link" className="-mr-3 px-3">
            <Link href="/" prefetch={false}>
              Voltar para o app
            </Link>
          </Button>
        </div>
      </header>
      <main className="px-gutter pt-8 pb-[calc(3rem+env(safe-area-inset-bottom))] lg:pt-12">
        {/* o título e o índice só grudam se a janela for alta o bastante para o índice caber inteiro.
            32rem dá ~70 caracteres por linha na Archivo; 65ch daria mais de 80 */}
        <div className="mx-auto max-w-[32rem] lg:grid lg:max-w-[50rem] lg:grid-cols-[14rem_32rem] lg:items-start lg:gap-x-16">
          <div className="lg:pt-6 lg:[@media(min-height:44rem)]:sticky lg:[@media(min-height:44rem)]:top-8">
            <h1 className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">Privacidade</h1>
            <p className="mt-1 text-sm text-balance text-muted-foreground">
              Última atualização:{' '}
              <time dateTime={PRIVACY_UPDATED_AT} className="whitespace-nowrap">
                {updatedAt}
              </time>
            </p>
            <nav aria-labelledby="privacy-index" className="mt-8 hidden lg:block print:hidden">
              <p id="privacy-index" className="text-sm text-muted-foreground">
                Nesta página
              </p>
              <ul className="mt-2 border-l">
                {PRIVACY_SECTIONS.map(({ id, title }) => (
                  <li key={id}>
                    <a
                      href={`#${id}`}
                      className="-ml-px flex min-h-11 items-center border-l border-transparent py-1 pl-3 text-sm text-muted-foreground hover:border-foreground hover:text-foreground pointer-fine:min-h-9"
                    >
                      {title}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <article className="mt-6 space-y-8 lg:mt-0">
            <p className={`border-t pt-6 ${PROSE}`}>{PRIVACY_INTRO}</p>
            {PRIVACY_SECTIONS.map(({ id, title, body }) => (
              <section key={id} id={id} aria-labelledby={`${id}-title`} className="border-t pt-6">
                <h2
                  id={`${id}-title`}
                  className="text-[1.1875rem] leading-snug font-semibold tracking-[-0.01em] text-balance"
                >
                  {title}
                </h2>
                <div className={`mt-3 ${PROSE}`}>{body}</div>
              </section>
            ))}
            <div className="border-t pt-6 print:hidden">
              <Button asChild variant="outline" className="w-full sm:w-auto">
                <Link href="/" prefetch={false}>
                  Voltar para o app
                </Link>
              </Button>
            </div>
          </article>
        </div>
      </main>
    </>
  );
}
