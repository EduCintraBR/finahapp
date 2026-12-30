'use client';

import Link from 'next/link';
import { SlidersHorizontal } from 'lucide-react';
import { chipVariants } from '@/components/ui/chip';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { FilterOption } from '@/components/ui/filter-chip';
import { cn } from '@/lib/utils';

export type FilterGroup = {
  label: string;
  value?: string;
  options: FilterOption[];
};

/**
 * Painel "Mais filtros" de Lançamentos (UX-5): reúne Meio, De quem é e Quem lançou direto num único painel (sem
 * painel dentro de painel). Cada opção é um link que troca só o seu parâmetro na URL.
 */
export function MoreFilters({ groups }: { groups: FilterGroup[] }) {
  const activeCount = groups.filter((g) => Boolean(g.value)).length;
  const label = activeCount > 0 ? `Mais filtros (${activeCount})` : 'Mais filtros';
  // EDU-107: com 1 pessoa sobra só "Meio"; a descrição para leitor de tela acompanha
  const description =
    groups.length === 1 && groups[0]?.label === 'Meio'
      ? 'Escolha o meio de pagamento.'
      : 'Escolha meio de pagamento, de quem é ou quem lançou.';
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" className={chipVariants({ active: activeCount > 0 })}>
          <SlidersHorizontal className="size-3.5" aria-hidden />
          {label}
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mais filtros</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[65dvh] space-y-5 overflow-y-auto py-1">
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label} className="space-y-2">
              <h3 className="text-sm font-medium text-muted-foreground">{g.label}</h3>
              <ul className="flex flex-wrap gap-2">
                {g.options.map((o) => (
                  <li key={o.href} className="max-w-full">
                    <DialogClose asChild>
                      <Link
                        href={o.href}
                        scroll={false}
                        aria-current={o.active ? 'true' : undefined}
                        // nome longo quebra linha em vez de sair do painel (EDU-107)
                        className={cn(
                          chipVariants({ active: o.active }),
                          'h-auto min-h-9 max-w-full py-1.5 break-words whitespace-normal',
                        )}
                      >
                        {o.label}
                      </Link>
                    </DialogClose>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
