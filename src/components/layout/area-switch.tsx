'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Check } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { AREAS, areaOf, type Area } from './nav-items';

const ORDER: Area[] = ['financas', 'casa'];

/** A marca: o "f" com a barra amarela num quadrado de tinta de 28px (o mesmo desenho do `public/icon.svg`). */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 64 64" className={cn('size-7', className)}>
      <rect width="64" height="64" rx="9" className="fill-foreground" />
      {/* o desenho vai 2 unidades à direita para o "f" (16–44) ficar no centro do quadrado */}
      <g transform="translate(2 0)">
        <path d="M24 52V20c0-6 3.8-9 10-9h8v8h-5c-2.2 0-3 .9-3 3v30z" className="fill-background" />
        <path d="M16 26h28v8H16z" className="fill-accent-fill" />
      </g>
    </svg>
  );
}

/**
 * Celular (< 768px): a marca "f" no topo abre a escolha da área (Finanças ou Casa, D81). A partir de 768px a troca
 * fica no pé do trilho e da sidebar (`AreaLink`).
 */
export function AreaMenu() {
  const current = areaOf(usePathname());
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`Área: ${AREAS[current].label}. Trocar de área`}
          className="flex size-11 items-center justify-center rounded-md"
        >
          <BrandMark />
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ir para</DialogTitle>
          <DialogDescription className="sr-only">Escolha a área do app.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border bg-card">
          {ORDER.map((a) => {
            const { href, label, description, icon: Icon } = AREAS[a];
            const active = a === current;
            return (
              <li key={a}>
                <DialogClose asChild>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className="flex min-h-16 items-center gap-3 px-4 py-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-[550]">{label}</span>
                      <span className="block text-meta text-muted-foreground">{description}</span>
                    </span>
                    {active && <Check className="size-5 shrink-0" aria-label="Área atual" />}
                  </Link>
                </DialogClose>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

/** Trilho e sidebar (≥ 768px): link para a outra área, no pé da navegação. */
export function AreaLink({ variant }: { variant: 'rail' | 'sidebar' }) {
  const current = areaOf(usePathname());
  const other = AREAS[current === 'casa' ? 'financas' : 'casa'];
  const Icon = other.icon;
  return (
    <Link
      href={other.href}
      title={other.description}
      className={
        variant === 'rail'
          ? 'flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-xs font-medium text-muted-foreground [font-stretch:88%] focus-visible:outline-offset-[-2px] pointer-fine:hover:text-foreground'
          : 'flex min-h-11 items-center gap-3 rounded-md px-2 text-sm text-muted-foreground pointer-fine:min-h-10 pointer-fine:hover:bg-accent pointer-fine:hover:text-foreground'
      }
    >
      <span
        className={
          variant === 'rail'
            ? 'flex h-7 w-12 items-center justify-center'
            : 'flex h-7 w-8 items-center justify-center'
        }
      >
        <Icon className={variant === 'rail' ? 'size-5' : 'size-[18px]'} aria-hidden />
      </span>
      <span>
        <span className="sr-only">Ir para </span>
        {other.label}
      </span>
    </Link>
  );
}
