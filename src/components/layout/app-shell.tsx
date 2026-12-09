import Link from 'next/link';
import { Suspense } from 'react';
import type { ISODate } from '@/domain/dates';
import { HideValuesToggle } from '@/components/money/hide-values';
import { Toaster } from '@/components/ui/toaster';
import { ThemeQuickToggle } from '@/components/theme/theme-controls';
import { AppNav } from './app-nav';
import { AreaMenu } from './area-switch';
import { KeyboardShortcuts } from './keyboard-shortcuts';
import { MonthSelector } from './month-selector';
import { NAV_ITEMS } from './nav-items';
import { NewEntryPanel } from './new-entry-sheet';
import { SidebarToggle } from './sidebar-toggle';

/**
 * Shell do app (DESIGN.md §6 e §7): topo opaco (sem desfoque) separado por fio, a navegação em três formas
 * (`AppNav`), o painel do (+), os atalhos de teclado e o conteúdo, que para de crescer em 1216px (as margens crescem).
 * Todo elemento fixo respeita a safe-area; a altura mínima é `100dvh`.
 */
export function AppShell({
  user,
  currentMonth,
  children,
}: {
  user: { name: string };
  currentMonth: ISODate;
  children: React.ReactNode;
}) {
  const initial = user.name.trim().charAt(0).toUpperCase() || '?';
  return (
    <div className="min-h-dvh md:pl-[calc(5rem+env(safe-area-inset-left))] nav-wide:pl-60">
      <a
        href="#conteudo"
        className="fixed top-2 left-2 z-[60] -translate-y-24 rounded-md bg-foreground px-4 py-3 text-sm font-semibold text-background focus-visible:translate-y-[env(safe-area-inset-top)]"
      >
        Pular para o conteúdo
      </a>
      <header className="sticky top-0 z-30 border-b bg-background pt-safe print:hidden">
        <div className="px-gutter">
          <div className="mx-auto grid h-14 max-w-[76rem] grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] items-center gap-2 md:grid-cols-[auto_minmax(0,1fr)_auto]">
            <div>
              {/* celular: a marca "f" abre a troca de área (D81); a partir de 768px ela fica no pé da navegação */}
              <div className="md:hidden">
                <AreaMenu />
              </div>
              {/* ≥ 1280px: recolhe a sidebar para o trilho (D96) */}
              <SidebarToggle className="-ml-3" />
            </div>
            {/* o meio existe mesmo nas telas sem seletor de mês: tema, perfil e o olho ficam sempre à direita */}
            <div className="flex min-w-0 justify-center md:justify-start">
              <Suspense fallback={<div className="h-11" />}>
                <MonthSelector currentMonth={currentMonth} className="md:-ml-3" />
              </Suspense>
            </div>
            <div className="flex items-center justify-end md:gap-1">
              {/* D-UI-6: no celular o tema sai do topo e fica em Ajustes (pelo perfil, ao lado) */}
              <ThemeQuickToggle className="hidden md:inline-flex" />
              <Link
                href={NAV_ITEMS.settings.href}
                aria-label={`${user.name} — ajustes`}
                className="flex size-11 shrink-0 items-center justify-center rounded-md"
              >
                <span
                  aria-hidden
                  className="flex size-8 items-center justify-center rounded-md border bg-card text-sm font-semibold"
                >
                  {initial}
                </span>
              </Link>
              <HideValuesToggle />
            </div>
          </div>
        </div>
      </header>
      {/* espaço no fim = barra inferior (4rem) + folga + o indicador do iPhone: nada fica atrás da barra */}
      <main
        id="conteudo"
        className="px-gutter pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pt-6 md:pb-[calc(2rem+env(safe-area-inset-bottom))] print:m-0 print:p-0"
      >
        <div className="mx-auto w-full max-w-[76rem] print:max-w-none">{children}</div>
      </main>
      <Suspense>
        <AppNav />
        <KeyboardShortcuts />
      </Suspense>
      <NewEntryPanel />
      <Toaster />
    </div>
  );
}
