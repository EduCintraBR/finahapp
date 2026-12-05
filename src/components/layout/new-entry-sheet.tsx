'use client';

import Link from 'next/link';
import { useRef, useSyncExternalStore } from 'react';
import { ArrowDownLeft, ArrowUpRight, CreditCard, Utensils, type LucideIcon } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Option = { href: string; label: string; hint: string; icon: LucideIcon };

const OPTIONS: Option[] = [
  { href: '/lancamentos/novo', label: 'Despesa', hint: 'Saiu ou vai sair da conta', icon: ArrowUpRight },
  { href: '/lancamentos/novo?tipo=receita', label: 'Receita', hint: 'Entrou na conta', icon: ArrowDownLeft },
  {
    href: '/lancamentos/novo?tipo=cartao',
    label: 'Compra no cartão',
    hint: 'À vista ou parcelada',
    icon: CreditCard,
  },
  {
    href: '/lancamentos/novo?tipo=beneficio',
    label: 'Gasto no benefício',
    hint: 'Vale-alimentação ou refeição',
    icon: Utensils,
  },
];

// ─── um painel só para o app inteiro: o (+) da barra, o do trilho, o "Lançar" da sidebar e o atalho N o abrem ───

let open = false;
/** quem estava com o foco ao abrir (o botão, ou o que estava focado quando veio pelo atalho N): recebe o foco de volta */
let returnFocus: HTMLElement | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Abre o painel. `trigger` recebe o foco de volta ao fechar (no Safari, tocar num botão não o foca). */
export function openNewEntry(trigger?: HTMLElement | null) {
  if (open) return;
  returnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  open = true;
  emit();
}

function setOpen(next: boolean) {
  open = next;
  emit();
}

/**
 * Painel do (+): escolhe o tipo antes de abrir o formulário (2 toques a partir de qualquer tela). Sheet de baixo no
 * celular e janela central a partir de 768×600 (UX-10, no `Dialog`). O foco entra na 1ª opção, não no "Fechar".
 */
export function NewEntryPanel() {
  const isOpen = useSyncExternalStore(
    subscribe,
    () => open,
    () => false,
  );
  const first = useRef<HTMLAnchorElement>(null);
  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          first.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          // sem DialogTrigger, o Radix não sabe para onde voltar: devolve a quem abriu (se ainda estiver na tela)
          const target = returnFocus;
          returnFocus = null;
          if (target?.isConnected && target.offsetParent !== null) {
            e.preventDefault();
            target.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Novo lançamento</DialogTitle>
          <DialogDescription>O que você quer lançar?</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {OPTIONS.map(({ href, label, hint, icon: Icon }, i) => (
            <DialogClose key={href} asChild>
              <Link
                ref={i === 0 ? first : undefined}
                href={href}
                className="flex min-h-28 flex-col gap-2 rounded-lg border bg-card p-3 transition-[background-color] duration-120 ease-concreto hover:bg-accent active:bg-accent/60"
              >
                <span className="flex size-8 items-center justify-center rounded-sm border border-rule-strong text-foreground">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="text-base leading-tight font-semibold">{label}</span>
                <span className="text-meta text-muted-foreground">{hint}</span>
              </Link>
            </DialogClose>
          ))}
        </div>
        <p className="text-center text-sm text-muted-foreground">
          Conta que se repete todo mês ou assinatura?{' '}
          <DialogClose asChild>
            <Link href="/fixos/novo" className="font-medium text-foreground underline underline-offset-4">
              Cadastre em Fixos
            </Link>
          </DialogClose>
        </p>
      </DialogContent>
    </Dialog>
  );
}
