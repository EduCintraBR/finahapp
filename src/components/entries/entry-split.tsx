'use client';

import Link from 'next/link';
import { unstable_rethrow, usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Component,
  startTransition,
  useCallback,
  useEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { withDetail } from './split-url';

/** a partir de 1024px (lg) a lista e o detalhe ficam lado a lado (D-UI-8) */
const SPLIT_QUERY = '(min-width: 64rem)';
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

// pedidos de foco entre a lista (que abre/fecha) e o painel (que monta depois, dentro do Suspense)
let focusTitleOf: string | null = null;
let focusRowOf: string | null = null;

/**
 * Lista de `/lancamentos` com o painel do detalhe (D-UI-8). As linhas seguem `<Link href="/lancamentos/<id>">`: no
 * celular, no iPad em pé, com modificador (nova aba) ou sem JS, abrem a tela inteira. A partir de 1024px, o clique
 * simples abre o painel (`?detalhe=<id>`, sem rolar a lista): `push` ao abrir (Voltar do navegador fecha) e `replace`
 * ao trocar de linha (não empilha histórico). `Esc` fecha o painel só quando não há diálogo ou menu aberto (o 1º `Esc`
 * é do diálogo) nem foco num campo, e o foco volta para a linha.
 */
export function EntrySplitList({ activeId, children }: { activeId?: string; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = useCallback(
    (id: string | null) => `${pathname}${withDetail(params.toString(), id)}`,
    [pathname, params],
  );

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const row = (e.target as Element).closest<HTMLAnchorElement>('a[data-entry-id]');
    if (!row || !window.matchMedia(SPLIT_QUERY).matches) return;
    e.preventDefault();
    e.stopPropagation();
    const id = row.dataset.entryId!;
    if (id === activeId) return;
    focusTitleOf = id;
    if (activeId) router.replace(hrefFor(id), { scroll: false });
    else router.push(hrefFor(id), { scroll: false });
  };

  useEffect(() => {
    if (!activeId) return;
    const close = () => {
      focusRowOf = activeId;
      router.replace(hrefFor(null), { scroll: false });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector(OVERLAY)) return;
      if ((e.target as Element).matches?.('input, textarea, select')) return; // no campo, o Esc é do campo
      close();
    };
    // "Fechar" é um link (funciona sem JS); com JS, devolve o foco à linha
    const onClose = (e: Event) => {
      if ((e.target as Element).closest?.('[data-pane-close]')) focusRowOf = activeId;
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClose, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClose, true);
    };
  }, [activeId, hrefFor, router]);

  useEffect(() => {
    if (activeId || !focusRowOf) return;
    const id = focusRowOf;
    focusRowOf = null;
    document
      .querySelector<HTMLElement>(`a[data-entry-id="${CSS.escape(id)}"]`)
      ?.focus({ preventScroll: true });
  }, [activeId]);

  return (
    <div onClickCapture={onClickCapture} data-split-list="">
      {children}
    </div>
  );
}

/** Move o foco para o título do painel quando ele abre por clique (no F5 o foco fica onde o navegador põe). */
export function DetailPaneFocus({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusTitleOf !== id) return;
    focusTitleOf = null;
    ref.current?.querySelector<HTMLElement>('#entry-detail-title')?.focus({ preventScroll: true });
  }, [id]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}

/** Falha ao carregar o detalhe fica dentro do painel: a lista continua de pé. */
export class DetailErrorBoundary extends Component<
  { closeHref: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(error: unknown) {
    unstable_rethrow(error); // redirect e notFound são do Next, não falha do painel
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <DetailError closeHref={this.props.closeHref} reset={() => this.setState({ failed: false })} />;
  }
}

function DetailError({ closeHref, reset }: { closeHref: string; reset: () => void }) {
  const router = useRouter();
  return (
    <div role="alert" className="space-y-3 rounded-lg border bg-card p-4">
      <p className="text-sm">Não deu para abrir este lançamento agora.</p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="h-11"
          onClick={() =>
            // juntos na transição: o aviso só sai quando os dados novos chegam (senão redesenha a resposta com erro)
            startTransition(() => {
              router.refresh();
              reset();
            })
          }
        >
          Tentar de novo
        </Button>
        <Button asChild variant="ghost" className="h-11">
          <Link href={closeHref} replace scroll={false} data-pane-close="">
            Fechar
          </Link>
        </Button>
      </div>
    </div>
  );
}

/** Blocos do painel enquanto o detalhe carrega (só cinza, nenhum número). */
export function EntryDetailSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-busy className="space-y-5" data-testid="detail-loading">
      <span className="sr-only">Carregando o lançamento…</span>
      <Skeleton className="h-11 w-3/4" />
      <div className="space-y-4 rounded-lg border bg-card p-4">
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-9 w-40" />
        <div className="space-y-2 border-t pt-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      </div>
      <Skeleton className="h-11 w-full" />
    </div>
  );
}
