'use client';

import { useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { withMonth } from './month-link';
import { areaOf } from './nav-items';
import { openNewEntry } from './new-entry-sheet';

/** Campo onde a tecla é texto, não atalho. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return true;
  return (
    target.closest('[contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"]') !==
    null
  );
}

/** Painel, janela, menu ou lista de opções aberta: as teclas são dela (o Esc o próprio Radix trata e devolve o foco). */
function overlayOpen(): boolean {
  return (
    document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null
  );
}

export type Shortcut = 'new-entry' | 'search' | 'month-prev' | 'month-next' | 'hide-values';

/**
 * Qual atalho a tecla pede (DESIGN.md §10), ou nada. Usa `e.key` (o caractere), então `[` e `]` valem no teclado
 * ABNT2 sem depender da posição da tecla. Fica de fora: Ctrl/Alt/Meta (atalhos do navegador e do sistema; AltGr
 * chega como Ctrl+Alt), composição de acento (`isComposing`, keyCode 229), tecla repetida e foco em campo editável.
 */
export function shortcutFor(
  e: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing' | 'keyCode' | 'repeat' | 'target'
  >,
): Shortcut | null {
  if (e.isComposing || e.keyCode === 229 || e.repeat) return null;
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  if (isEditableTarget(e.target)) return null;
  switch (e.key) {
    case 'n':
    case 'N':
      return 'new-entry';
    case '/':
      return 'search';
    case '[':
      return 'month-prev';
    case ']':
      return 'month-next';
    case 'v':
    case 'V':
      return 'hide-values';
    default:
      return null;
  }
}

const SEARCH = 'form[role="search"] input[type="search"][name="q"]';

// tentativa agendada: um laço só por vez
let retry: number | undefined;

/** Para as tentativas de focar a busca. */
export function stopFocusSearch() {
  window.clearTimeout(retry);
  retry = undefined;
}

/** Saiu de Lançamentos: a busca de outra tela não pode pegar o foco. */
export function leftSearchRoute(pathname: string) {
  if (pathname !== '/lancamentos') stopFocusSearch();
}

/** Foca a busca assim que ela aceita o foco: até 50 novas tentativas, de 100 ms em 100 ms. */
export function focusSearchWhenReady(tries = 50) {
  // um novo "/" troca o laço anterior
  stopFocusSearch();
  const inputs = [...document.querySelectorAll<HTMLInputElement>(SEARCH)];
  const active = document.activeElement;
  // a pessoa já está em outro campo: não tira o foco dela
  if (isEditableTarget(active) && !inputs.includes(active as HTMLInputElement)) return;
  // campo ainda escondido (conteúdo transmitido fora do lugar) não pega o foco: usa o que pegar, senão tenta de novo
  for (const input of inputs) {
    input.focus();
    if (document.activeElement === input) {
      input.select();
      return;
    }
  }
  if (tries > 0) retry = window.setTimeout(() => focusSearchWhenReady(tries - 1), 100);
}

/**
 * Atalhos do teclado físico (iPad com teclado, notebook, desktop), num listener só, no shell:
 * `N` novo lançamento (abre o painel do +; na Casa, a entrada de estoque), `/` busca em Lançamentos, `[` / `]` mês
 * anterior / próximo (nas telas com seletor de mês), `V` oculta ou mostra os valores e `Esc` fecha sheet, dialog e menu
 * (Radix). Com um painel aberto, só o Esc vale.
 */
export function KeyboardShortcuts() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  // fora de Lançamentos (ou sem o shell), nada de tentativa pendente
  useEffect(() => leftSearchRoute(pathname), [pathname]);
  useEffect(() => stopFocusSearch, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const shortcut = shortcutFor(e);
      if (!shortcut || overlayOpen()) return;

      if (shortcut === 'new-entry') {
        e.preventDefault();
        if (areaOf(pathname) === 'casa') router.push('/casa/entrada');
        else openNewEntry();
      } else if (shortcut === 'search') {
        e.preventDefault();
        if (pathname !== '/lancamentos') router.push(withMonth('/lancamentos', params));
        focusSearchWhenReady();
      } else {
        // o olho do cabeçalho e as setas do mês (estas existem só nas telas que dependem do mês)
        const control = document.querySelector<HTMLElement>(`[data-shortcut="${shortcut}"]`);
        if (!control) return;
        e.preventDefault();
        control.click();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    // sinal de que os atalhos já respondem (o E2E espera por ele em vez de repetir a tecla)
    document.documentElement.dataset.shortcuts = 'on';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      delete document.documentElement.dataset.shortcuts;
    };
  }, [router, pathname, params]);

  return null;
}
