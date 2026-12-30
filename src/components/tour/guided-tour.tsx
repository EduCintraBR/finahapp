'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { HOME_TITLE_ID } from '@/lib/first-balance';
import { cn } from '@/lib/utils';
import {
  availableStops,
  mapStop,
  screenFit,
  stepFrom,
  stopButtons,
  stopContent,
  stopCounter,
  type NavForm,
  type ScreenFit,
  type StopId,
  type TourAnchor,
} from './tour-steps';

/** Texto do aviso depois de `Pular tour` ou `Esc` (UX-EDU-160). */
export const TOUR_NOTICE = 'Para ver de novo: Ajustes, Ver o tour de novo.';
const NOTICE_MS = 5_000;
/** A moldura fica 6px para fora do item: 4px livres + a linha de 2px (DESENHO-EDU-161). */
const FRAME_OUT = 6;
/** Folgas da parada 1 em tela baixa: 12px da moldura ao cartão e 4px do cartão à barra. */
const CARD_GAP = 12;
/** Altura da seta: o radix soma a seta ao `sideOffset`, então o vão até a moldura é CARD_GAP. */
const ARROW_H = 10;
/** Parada 1: a seta fica a 40px da borda do cartão (a moldura é larga e o radix esconderia a seta). */
const SALDO_ARROW_AT = 40;
const BAR_GAP = 4;
/** Distância mínima do cartão à borda da tela (a mesma do `collisionPadding`). */
const EDGE = 16;
/**
 * Parada 1 sem espaço nem para o topo (texto grande): o cartão sobe por cima da moldura e fica logo abaixo do rótulo do
 * saldo. O rótulo perde linhas inteiras, nunca meia linha, e só para o texto do cartão mostrar estas linhas.
 */
const MIN_TEXT_LINES = 2;

// ───────────── estado compartilhado: "Ver o tour de novo" e quem se esconde durante o tour ─────────────

/**
 * Os dois pedidos são da PESSOA, não da aba: Sair e Entrar não recarrega a página e esta memória continua. Guardam a
 * chave dela (`personKey`, do servidor), para quem entra depois na mesma aba ter o próprio tour.
 */
let replayRequestedFor: string | null = null;
/** Para quem o início automático já rodou: o Início guardado pelo "Voltar" do navegador não reabre o tour. */
let autoStartDoneFor: string | null = null;
let tourOpen = false;
const openListeners = new Set<() => void>();

/**
 * "Ver o tour de novo" (Ajustes): pede o tour para o próximo Início desta aba. Fica só na memória: recarregar a página
 * não repete o tour, e nada vai para a barra de endereço.
 */
export function requestTourReplay(personKey: string) {
  replayRequestedFor = personKey;
}

function notifyOpen() {
  openListeners.forEach((l) => l());
}

function setTourOpen(open: boolean) {
  if (tourOpen === open) return;
  tourOpen = open;
  notifyOpen();
}

function subscribeOpen(cb: () => void) {
  openListeners.add(cb);
  return () => {
    openListeners.delete(cb);
  };
}

/**
 * Prioridade no Início (UX-EDU-160): o tour vem antes dos "Primeiros passos", que esperam o tour acabar. Com o tour
 * pendente (`pending`, do servidor) já nasce escondido, para não piscar até o tour abrir.
 */
export function HideWhileTour({
  personKey,
  pending = false,
  children,
}: {
  personKey: string;
  pending?: boolean;
  children: React.ReactNode;
}) {
  const hidden = useSyncExternalStore(
    subscribeOpen,
    () => tourOpen || (pending && autoStartDoneFor !== personKey),
    () => pending,
  );
  return hidden ? null : children;
}

// ───────────── leitura da tela ─────────────

function hasBox(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** A marca visível: o menu existe três vezes no HTML e o CSS esconde duas. */
function visibleAnchor(anchor: TourAnchor): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${anchor}"]`))
    if (hasBox(el)) return el;
  return null;
}

function currentForm(): NavForm | null {
  for (const el of document.querySelectorAll<HTMLElement>('[data-nav-form]'))
    if (hasBox(el)) return el.dataset.navForm as NavForm;
  return null;
}

function stopsNow(form: NavForm): StopId[] {
  return availableStops(form, (s) => visibleAnchor(s) !== null);
}

type Rect = { top: number; left: number; width: number; height: number };

/** A moldura em volta do item, parada na borda da tela (`Mais` no canto da barra, o trilho colado à esquerda). */
function frameRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const left = Math.max(0, r.left - FRAME_OUT);
  const top = Math.max(0, r.top - FRAME_OUT);
  const right = Math.min(vw, r.right + FRAME_OUT);
  const bottom = Math.min(vh, r.bottom + FRAME_OUT);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Menu mais alto que a tela (texto grande, janela baixa): rola o menu até o item da parada, com a folga da moldura.
 * Grupo maior que a tela começa do alto. Só o trilho e o menu lateral rolam; a barra nunca.
 */
function revealInMenu(el: HTMLElement) {
  const menu = el.closest<HTMLElement>('#app-nav');
  if (!menu || menu.scrollHeight <= menu.clientHeight) return;
  const item = el.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const above = item.top - FRAME_OUT - box.top;
  const below = item.bottom + FRAME_OUT - box.bottom;
  if (above < 0) menu.scrollTop += above;
  else if (below > 0) menu.scrollTop += Math.min(below, above);
}

const px = (value: string) => Number(value.replace('px', ''));

/**
 * Onde o cartão da parada 1 pode começar quando cobre a moldura: na linha do rótulo do saldo (a primeira do topo) em
 * que o rótulo cabe inteiro ou, sem espaço, na mais baixa que ainda deixa `MIN_TEXT_LINES` do texto à vista.
 */
function lowestLabelCut(top: HTMLElement, card: HTMLElement, body: HTMLElement, text: HTMLElement | null) {
  const label = top.querySelector('p');
  if (!label) return top.getBoundingClientRect().top;
  const { top: labelTop, height } = label.getBoundingClientRect();
  const line = px(getComputedStyle(label).lineHeight) || height;
  const all = Math.max(1, Math.round(height / line));
  const textLine = text ? px(getComputedStyle(text).lineHeight) || 0 : 0;
  const toText = text
    ? text.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
    : 0;
  const need = card.offsetHeight - body.clientHeight + toText + MIN_TEXT_LINES * textLine;
  const room = window.innerHeight - EDGE - need - BAR_GAP - labelTop;
  const lines = Math.min(all, Math.max(1, Math.floor(room / line)));
  return labelTop + lines * line + BAR_GAP;
}

type Tour = { stop: StopId; form: NavForm };

/**
 * Tour guiado do Início (EDU-163; textos UX-EDU-160, desenho DESENHO-EDU-161). Véu com recorte, moldura de verdade
 * no item real do menu visível e um cartão (Popover do radix-ui, sem biblioteca nova) com contador, `Pular tour`,
 * `Voltar` e `Próximo`/`Concluir`. Não troca de tela nem mexe em dado: a única gravação é `onSeen` ("visto"), quando a
 * primeira parada aparece, e só no tour automático. Se ela falhar, segue sem mensagem e tenta na parada seguinte.
 */
export function GuidedTour({
  personKey,
  autoStart = false,
  onSeen,
}: {
  /** quem está na sessão (chave do servidor): o tour automático e o "ver de novo" valem só para ela */
  personKey: string;
  /** pessoa que ainda não viu o tour (o Início decide no servidor) */
  autoStart?: boolean;
  /** grava o "visto" da pessoa da sessão; não recebe id */
  onSeen?: () => Promise<{ ok: boolean } | void>;
}) {
  const [tour, setTour] = useState<Tour | null>(null);
  const [notice, setNotice] = useState(false);
  const [frame, setFrame] = useState<Rect | null>(null);
  const [compact, setCompact] = useState(false);
  /** Parada 1: altura da âncora do cartão quando ele precisa subir por cima da moldura (null = a moldura toda). */
  const [anchorH, setAnchorH] = useState<number | null>(null);
  /** Botões em tela baixa para o tamanho do texto (`screenFit`). */
  const [{ tight, row }, setFit] = useState<ScreenFit>({ tight: false, row: false });
  /** O texto não cabe inteiro: a rolagem entra no Tab, para as setas e PageDown funcionarem nela. */
  const [scrolls, setScrolls] = useState(false);
  /** Há texto abaixo da borda: mostra o degradê (o iPhone esconde a barra de rolagem). */
  const [more, setMore] = useState(false);
  const [tick, setTick] = useState(0);
  const mark = useRef(false);
  const seen = useRef<'no' | 'saving' | 'ok'>('no');
  const cardRef = useRef<HTMLDivElement | null>(null);
  // o cartão monta um commit depois (Portal): em estado, para o ResizeObserver nascer com ele; ref estável
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);
  const setCard = useCallback((el: HTMLDivElement | null) => {
    cardRef.current = el;
    setCardEl(el);
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** O bloco de texto é outro a cada parada (`key`): em estado, para o ResizeObserver acompanhar. */
  const [textEl, setTextEl] = useState<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();

  // abre sozinho (pessoa nova) ou por "Ver o tour de novo"
  useEffect(() => {
    const autoPending = () => autoStart && autoStartDoneFor !== personKey;
    if (replayRequestedFor !== personKey && !autoPending()) return;
    // o pedido só é consumido no quadro seguinte: no modo estrito o efeito roda duas vezes e o 1º é desfeito
    const id = requestAnimationFrame(() => {
      const replay = replayRequestedFor === personKey;
      replayRequestedFor = null;
      const auto = autoPending() && !replay;
      if (autoStart) autoStartDoneFor = personKey;
      mark.current = auto;
      const form = currentForm();
      const first = form && stopsNow(form)[0];
      // nenhuma parada na tela: não abre e não marca "visto" (os "Primeiros passos" aparecem)
      if (!form || !first) {
        notifyOpen();
        return;
      }
      window.scrollTo({ top: 0 });
      // já aberto para quem se esconde: sem um quadro de "Primeiros passos" entre o fim da espera e o tour
      setTourOpen(true);
      setTour({ stop: first, form });
    });
    return () => cancelAnimationFrame(id);
  }, [autoStart, personKey]);

  useEffect(() => {
    setTourOpen(tour !== null);
  }, [tour]);
  useEffect(() => () => setTourOpen(false), []);

  // "visto" quando a parada aparece; falhou, tenta de novo na próxima
  useEffect(() => {
    if (!tour || !mark.current || !onSeen || seen.current !== 'no') return;
    seen.current = 'saving';
    onSeen().then(
      (r) => {
        seen.current = r && r.ok === false ? 'no' : 'ok';
      },
      () => {
        seen.current = 'no';
      },
    );
  }, [tour, onSeen]);

  // girar o aparelho, mudar a janela ou recolher o menu: refaz forma, parada, destaque e a conta da tela baixa
  useEffect(() => {
    if (!tour) return;
    const onResize = () => setTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const mo = new MutationObserver(onResize);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      mo.disconnect();
    };
  }, [tour]);

  // o menu pode rolar durante o tour (`revealInMenu`): ao fechar, volta para onde estava
  const open = tour !== null;
  useLayoutEffect(() => {
    const menu = open ? document.getElementById('app-nav') : null;
    if (!menu) return;
    const before = menu.scrollTop;
    return () => {
      menu.scrollTop = before;
    };
  }, [open]);

  /* eslint-disable react-hooks/set-state-in-effect -- medida do DOM (caixa da âncora, forma do menu) antes da pintura; o estado depende do que está na tela */
  useLayoutEffect(() => {
    // sem tour o cartão e a moldura nem renderizam; a moldura velha é trocada antes da pintura ao reabrir
    if (!tour) return;
    const form = currentForm();
    if (form && form !== tour.form) {
      const mapped = mapStop(tour.stop, tour.form, form);
      const av = stopsNow(form);
      const stop = av.includes(mapped)
        ? mapped
        : (stepFrom(mapped, 1, form, av) ?? stepFrom(mapped, -1, form, av));
      setTour(stop ? { stop, form } : null);
      return;
    }
    const fit = screenFit(
      getComputedStyle(document.documentElement).fontSize,
      window.innerWidth,
      window.innerHeight,
    );
    setFit((old) => (old.tight === fit.tight && old.row === fit.row ? old : fit));
    const el = visibleAnchor(tour.stop);
    if (!el) {
      const av = form ? stopsNow(form) : [];
      const stop = form && (stepFrom(tour.stop, 1, form, av) ?? stepFrom(tour.stop, -1, form, av));
      setTour(stop && form ? { stop, form } : null);
      return;
    }
    if (tour.stop === 'saldo') {
      // tela baixa: o saldo inteiro mais o cartão não cabem acima da barra → destaca só o topo (medida real, não px fixo)
      const card = cardRef.current;
      const body = scrollRef.current;
      const cardH = card && body ? card.offsetHeight - body.clientHeight + body.scrollHeight : 0;
      const bar = tour.form === 'bar' ? document.querySelector('[data-nav-form="bar"]') : null;
      const limit = bar ? bar.getBoundingClientRect().top - BAR_GAP : window.innerHeight - EDGE;
      const fits = el.getBoundingClientRect().bottom + FRAME_OUT + CARD_GAP + cardH <= limit;
      const top = visibleAnchor('saldo-topo');
      const useTop = !fits && top !== null;
      const rect = frameRect(useTop ? top : el);
      // nem o topo cabe (texto a 200%): o cartão sobe por cima da parte de baixo da moldura, em vez de virar uma tira
      const room = limit - (rect.top + rect.height) - CARD_GAP;
      const cut = card && body && top ? lowestLabelCut(top, card, body, textEl) : rect.top + rect.height;
      setAnchorH(
        cardH > room ? Math.min(rect.height, Math.max(cut, limit - cardH) - CARD_GAP - rect.top) : null,
      );
      setCompact(useTop);
      setFrame(rect);
      return;
    }
    revealInMenu(el);
    setAnchorH(null);
    setCompact(false);
    setFrame(frameRect(el));
  }, [tour, tick, textEl]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const readMore = useCallback(() => {
    const body = scrollRef.current;
    setMore(body !== null && body.scrollHeight - body.clientHeight - body.scrollTop > 1);
  }, []);

  // o cartão apareceu ou mudou de altura: refaz a conta da parada 1 com a altura real dele
  const cardShown = tour !== null && frame !== null;
  useEffect(() => {
    const card = cardEl;
    if (!cardShown || !card) return;
    const ro = new ResizeObserver(() => {
      const body = scrollRef.current;
      setScrolls(body !== null && body.scrollHeight > body.clientHeight + 1);
      readMore();
      setTick((t) => t + 1);
    });
    ro.observe(card);
    // o texto e a faixa dele mudam de altura sem o cartão mudar (outra parada, botões que saem da linha fixa)
    if (scrollRef.current) ro.observe(scrollRef.current);
    if (textEl) ro.observe(textEl);
    return () => ro.disconnect();
  }, [cardShown, cardEl, textEl, readMore]);

  // parada nova começa do alto do texto, mesmo se a anterior foi rolada
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tour]);

  // foco: se o botão focado sumiu (Voltar ao chegar na 1ª) ou rola com o texto, vai para Próximo
  useEffect(() => {
    if (!tour) return;
    const card = cardRef.current;
    const at = document.activeElement;
    if (!card) return;
    const inText = at !== scrollRef.current && scrollRef.current?.contains(at);
    if (!card.contains(at) || inText) primaryRef.current?.focus();
  }, [tour, tight, scrolls]);

  // aviso de 5s
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(false), NOTICE_MS);
    return () => clearTimeout(id);
  }, [notice]);

  const go = useCallback(
    (dir: 1 | -1) => {
      if (!tour) return;
      const av = stopsNow(tour.form);
      const to = stepFrom(tour.stop, dir, tour.form, av);
      if (to) setTour({ stop: to, form: tour.form });
      else if (dir === 1) setTour(null); // passou da última: Concluir
    },
    [tour],
  );
  const skip = useCallback(() => {
    setTour(null);
    // o texto chega depois que o resto da página deixou de estar escondido (modal): o leitor de tela lê o aviso
    requestAnimationFrame(() => requestAnimationFrame(() => setNotice(true)));
  }, []);

  const available = tour ? stopsNow(tour.form) : [];
  const content = tour && stopContent(tour.stop, tour.form);
  const counter = tour && stopCounter(tour.stop, available);
  const buttons = tour && stopButtons(tour.stop, available);
  const skipButton = buttons?.skip && (
    <Button variant="ghost" className="-ml-3 px-3" onClick={skip}>
      Pular tour
    </Button>
  );
  const backButton = buttons?.back && (
    <Button variant="outline" onClick={() => go(-1)}>
      Voltar
    </Button>
  );
  const side = tour?.stop === 'saldo' ? 'bottom' : tour?.form === 'bar' ? 'top' : 'right';

  return (
    <>
      <div
        role="status"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center px-4 md:bottom-6 md:left-[calc(5rem+env(safe-area-inset-left))] nav-wide:left-60"
      >
        {notice && (
          <div className="max-w-sm animate-in rounded-lg bg-foreground px-4 py-2.5 text-sm text-background shadow-overlay fade-in-0 slide-in-from-bottom-2">
            {TOUR_NOTICE}
          </div>
        )}
      </div>

      <PopoverPrimitive.Root open={cardShown} modal>
        {tour &&
          frame &&
          createPortal(
            <>
              {/* recebe todo toque e não faz nada: tocar fora do cartão não pula o tour */}
              <div aria-hidden className="fixed inset-0 z-50" data-testid="tour-blocker" />
              {/* moldura de verdade (borda), não só sombra: a sombra do véu some no alto contraste, a borda não */}
              <div
                aria-hidden
                data-testid="tour-frame"
                data-compact={compact ? '' : undefined}
                style={frame}
                className="pointer-events-none fixed z-50 animate-in rounded-lg border-2 border-card shadow-[0_0_0_200vmax_rgb(0_0_0/0.5)] transition-[top,left,width,height] duration-200 ease-concreto fade-in-0 dark:border-foreground"
              />
              {/* âncora invisível do cartão: a moldura toda, ou na parada 1 só a ponta esquerda (seta a 40px da borda) */}
              <PopoverPrimitive.Anchor asChild>
                <div
                  aria-hidden
                  style={
                    tour.stop === 'saldo'
                      ? {
                          ...frame,
                          width: Math.min(frame.width, SALDO_ARROW_AT * 2),
                          height: anchorH ?? frame.height,
                        }
                      : frame
                  }
                  className="pointer-events-none fixed transition-[top,left,width,height] duration-200 ease-concreto"
                />
              </PopoverPrimitive.Anchor>
            </>,
            document.body,
          )}
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            ref={setCard}
            aria-labelledby={titleId}
            aria-describedby={textId}
            data-testid="tour-card"
            side={side}
            align={tour?.stop === 'saldo' ? 'start' : 'center'}
            sideOffset={CARD_GAP - ARROW_H}
            collisionPadding={EDGE}
            updatePositionStrategy="always"
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              primaryRef.current?.focus();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              document.getElementById(HOME_TITLE_ID)?.focus();
            }}
            onEscapeKeyDown={(e) => {
              e.preventDefault();
              skip();
            }}
            onInteractOutside={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                go(1);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                go(-1);
              }
            }}
            className={cn(
              'z-50 flex max-h-[var(--radix-popover-content-available-height)] w-[min(calc(100vw-32px),21.5rem)] max-w-[var(--radix-popover-content-available-width)] animate-in rounded-lg border bg-card text-card-foreground shadow-overlay fade-in-0 outline-none dark:border-rule-strong',
              // celular deitado: mais largo, menos linhas
              'landscape:[@media(max-height:30rem)]:w-[min(calc(100vw-32px),30rem)]',
              !row && 'flex-col',
            )}
          >
            {content && counter && buttons && (
              // texto a 200% ou tela muito baixa: os botões (que quebram linha) ficam sempre à vista e o título com o
              // texto rola acima deles; se nem assim sobra lugar para o texto (`tight`), só o principal fica fixo. Os
              // botões fixos ficam fora da rolagem para não cortar o anel de foco.
              <>
                <div
                  ref={scrollRef}
                  data-testid="tour-text"
                  onScroll={readMore}
                  {...(scrolls && { role: 'region', 'aria-labelledby': titleId, tabIndex: 0 })}
                  className={cn(
                    'flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto focus-visible:-outline-offset-2',
                    tight ? 'px-3 pt-2' : 'px-4 pt-4',
                    row ? 'flex-1 rounded-l-lg' : 'rounded-t-lg',
                  )}
                >
                  {/* título e texto numa região viva: ao trocar de parada, o leitor de tela lê a nova */}
                  <div aria-live="polite" className="flex shrink-0 flex-col gap-2">
                    <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <h2 id={titleId} className="min-w-0 text-lg font-semibold break-words">
                        {content.title}
                      </h2>
                      <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                        <span aria-hidden>
                          {counter.index} de {counter.total}
                        </span>
                        <span className="sr-only">
                          Passo {counter.index} de {counter.total}
                        </span>
                      </span>
                    </div>
                    <div
                      ref={setTextEl}
                      id={textId}
                      key={tour?.stop}
                      className="shrink-0 animate-in space-y-1.5 text-sm duration-120 fade-in-0"
                    >
                      {content.lines.map((line) => (
                        <p key={line}>{line}</p>
                      ))}
                    </div>
                  </div>
                  {tight && (skipButton || backButton) && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2 pt-1 pb-2">
                      {skipButton}
                      {backButton}
                    </div>
                  )}
                  {/* há mais texto abaixo; presa à borda e com margem negativa: não ocupa espaço no texto */}
                  <div
                    aria-hidden
                    data-testid="tour-more"
                    className={cn(
                      'pointer-events-none sticky bottom-0 -mt-[calc(16px+0.5rem)] h-[16px] shrink-0 bg-linear-to-t from-card to-transparent',
                      tight ? '-mx-3' : '-mx-4',
                      !more && 'invisible',
                    )}
                  />
                </div>
                <div
                  className={cn(
                    'flex shrink-0 flex-wrap items-center gap-2',
                    tight ? cn('px-3 py-2', row ? 'border-l' : 'border-t') : 'px-4 pt-3 pb-4',
                  )}
                >
                  {!tight && skipButton}
                  <div className="ml-auto flex flex-wrap justify-end gap-2">
                    {!tight && backButton}
                    <Button ref={primaryRef} onClick={() => go(1)}>
                      {buttons.finish ? 'Concluir' : 'Próximo'}
                    </Button>
                  </div>
                </div>
              </>
            )}
            <PopoverPrimitive.Arrow asChild>
              <svg width={20} height={ARROW_H} viewBox="0 0 20 10" className="-translate-y-px" aria-hidden>
                <path d="M0 0 L10 10 L20 0" className="fill-card stroke-border dark:stroke-rule-strong" />
              </svg>
            </PopoverPrimitive.Arrow>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </>
  );
}
