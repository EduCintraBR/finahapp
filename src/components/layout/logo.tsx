import Link from 'next/link';
import { cn } from '@/lib/utils';

/** "finah" em caixa baixa, 800 e largo: a marca no topo da sidebar (≥ 1280px). */
export function Wordmark({ href = '/', className }: { href?: string; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        'flex min-h-11 items-center text-xl font-extrabold tracking-[-0.03em] [font-stretch:112%]',
        className,
      )}
    >
      finah
    </Link>
  );
}
