import Link from 'next/link';
import { Utensils } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { Tag } from '@/components/ui/tag';
import type { BenefitCardView } from '@/db/queries/benefits';
import { formatDateBR, formatMonthShort } from '@/domain/dates';

/** Cartão de benefícios (DESIGN.md §8): saldo total, saldo por carteira e próximo crédito. Sem opacidade nos
 * encerrados (contraste ≥ 4,5:1): a `Tag` diz o estado. */
export function BenefitSummaryCard({ c, href }: { c: BenefitCardView; href: string }) {
  return (
    <Link
      href={href}
      className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
            <Utensils aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="truncate text-base font-semibold">{c.name}</div>
            {c.issuer && <div className="truncate text-meta text-muted-foreground">{c.issuer}</div>}
          </div>
        </div>
        <Tag tone={c.ended || c.endMonth ? 'neutral' : 'paid'}>
          {c.ended ? 'Encerrado' : c.endMonth ? `Encerra em ${formatMonthShort(c.endMonth)}` : 'Ativo'}
        </Tag>
      </div>
      <div className="space-y-0.5">
        <div className="text-meta text-muted-foreground">Saldo total</div>
        <Amount
          cents={c.totalBalanceCents}
          className="block text-figure-m font-[650] tracking-[-0.02em] [font-stretch:108%]"
        />
      </div>
      <ul className="space-y-1 border-t pt-2.5 text-sm">
        {c.wallets.map((w) => (
          <li key={w.id} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-muted-foreground">{w.name}</span>
            <Amount cents={w.balanceCents} className="font-medium" />
          </li>
        ))}
      </ul>
      <p className="text-meta text-muted-foreground">
        {c.nextCreditDate
          ? `Próximo crédito em ${formatDateBR(c.nextCreditDate)}`
          : c.ended
            ? 'Sem novos créditos'
            : 'Sem crédito agendado'}
      </p>
    </Link>
  );
}
