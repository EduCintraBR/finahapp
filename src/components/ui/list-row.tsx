import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Linha de lista (DESIGN.md §8): ícone da categoria num quadrado vazado de 32px, título 16px/550, detalhe 13px em tinta
 * 2 com vírgulas (nunca " · "), valor à direita. 64px no toque e 52px com ponteiro fino. Com `href`, a linha inteira
 * é o link; a `action` (ex.: "Paguei") fica fora do link, para não aninhar controles, e leva o valor para o começo
 * da linha de detalhe ("− R$ 890,00 [Atrasada desde 28/11]"). `chevron` põe a seta de navegação no fim da linha (telas
 * "Mais"); só vale com `href` e sem `value`.
 */
export function ListRow({
  icon,
  title,
  detail,
  value,
  by,
  href,
  action,
  chevron,
  below,
  className,
  ...props
}: Omit<React.ComponentProps<'li'>, 'title' | 'value'> & {
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** fatos do detalhe; os textos vazios somem e o resto é unido por vírgula (menos ao lado de uma Tag) */
  detail?: React.ReactNode[];
  value?: React.ReactNode;
  /** quem lançou: inicial num quadrado de 18px no canto do ícone */
  by?: { initial: string; name: string };
  href?: string;
  action?: React.ReactNode;
  /** seta de navegação no fim da linha; só com `href` e sem `value` */
  chevron?: boolean;
  /** conteúdo sob a linha, fora do link (ex.: aviso com botão), alinhado ao título; vazio não ocupa espaço */
  below?: React.ReactNode;
}) {
  // Com `action` (ex.: "Paguei"), o valor sai da direita e abre a 2ª linha, antes da situação (esboço UX §7.1): o título
  // fica com a largura toda ao lado da ação e a Tag de atraso não disputa espaço com o valor.
  const valueInDetail = action !== undefined && value !== undefined;
  const facts = [...(valueInDetail ? [value] : []), ...(detail ?? [])].filter(
    (d) => d !== null && d !== undefined && d !== false && d !== '',
  );
  const body = (
    <>
      {icon !== undefined && (
        <span className="relative flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
          {icon}
          {by && (
            <span
              role="img"
              aria-label={`Lançado por ${by.name}`}
              className="absolute -right-1.5 -bottom-1.5 flex size-[18px] items-center justify-center rounded-[2px] bg-foreground text-[0.625rem] leading-none font-semibold text-background"
            >
              {by.initial}
            </span>
          )}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* nome longo quebra em até 2 linhas, sem cortar no meio da palavra ("Empréstimo consignado") */}
        <span className="line-clamp-2 text-base font-[550] break-words">{title}</span>
        {facts.length > 0 && (
          // Sem `truncate`: a situação (Tag) nunca é cortada; se não couber, o fato desce de linha.
          <span
            data-slot="list-row-detail"
            className="flex flex-wrap items-center gap-x-1 gap-y-1 text-meta text-muted-foreground"
          >
            {facts.map((f, i) => (
              // a Tag já separa pelo desenho: sem vírgula antes nem depois dela, e com um pouco mais de respiro
              <span
                key={i}
                className="inline-flex items-center has-data-[slot=tag]:mr-1 [&:has(+*_[data-slot=tag])]:mr-1 [&:has(+*_[data-slot=tag])>[data-comma]]:hidden [&:has([data-slot=tag])>[data-comma]]:hidden"
              >
                {f}
                {i < facts.length - 1 && <span data-comma="">,</span>}
              </span>
            ))}
          </span>
        )}
      </span>
      {value !== undefined && !valueInDetail && (
        <span className="shrink-0 text-right text-base">{value}</span>
      )}
      {chevron && href && value === undefined && (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
    </>
  );
  const rowBox = 'flex min-h-16 min-w-0 items-center gap-3 px-4 py-2 pointer-fine:min-h-13';
  return (
    <li
      data-slot="list-row"
      className={cn('flex items-center', below !== undefined && 'flex-wrap', className)}
      {...props}
    >
      {href ? (
        <Link
          href={href}
          className={cn(
            rowBox,
            // o ListGroup corta o que passa da borda (raio): o anel de foco vai para dentro
            'flex-1 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60',
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={cn(rowBox, 'flex-1')}>{body}</div>
      )}
      {action && <div className="shrink-0 pr-4">{action}</div>}
      {below && (
        <div className={cn('w-full px-4 pb-3 empty:hidden', icon !== undefined && 'pl-[3.75rem]')}>
          {below}
        </div>
      )}
    </li>
  );
}

/**
 * Folha de grupo: borda de 1px, raio de 8px, sem sombra, linhas separadas por fio. Nunca dentro de outro card.
 */
export function ListGroup({
  title,
  action,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'section'>, 'title'> & { title?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section
      data-slot="list-group"
      className={cn('overflow-hidden rounded-lg border bg-card', className)}
      {...props}
    >
      {(title || action) && (
        <header className="flex min-h-12 items-center justify-between gap-3 border-b px-4">
          {title && <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{title}</h2>}
          {action}
        </header>
      )}
      <ul className="divide-y">{children}</ul>
    </section>
  );
}
