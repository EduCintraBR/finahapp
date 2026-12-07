import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Topo padrão das telas (DESIGN.md §3 e §8): voltar (opcional, alvo de 44px), `h1` de 23px, subtítulo em tinta 2 e
 * ações à direita.
 */
export function PageHeader({
  title,
  description,
  back,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  back?: { href: string; label: string };
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1', className)}>
      {back && (
        <Button asChild variant="ghost" className="-ml-3 px-3 text-muted-foreground hover:text-foreground">
          <Link href={back.href}>
            <ArrowLeft aria-hidden /> {back.label}
          </Link>
        </Button>
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
