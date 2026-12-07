import Link from 'next/link';
import { cn } from '@/lib/utils';

/** A marca: o "f" com a barra amarela num quadrado de tinta (acompanha o tema; padrão 28px). */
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
