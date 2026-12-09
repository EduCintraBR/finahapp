import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { MORE_GROUPS } from '@/components/layout/nav-items';
import { withMonth } from '@/components/layout/month-link';
import { ListGroup, ListRow } from '@/components/ui/list-row';

export const metadata: Metadata = { title: 'Mais' };

/**
 * Aba "Mais" do celular: as seções que não cabem na barra inferior (no desktop estão na sidebar). Linhas planas
 * Concreto (DESIGN.md §8) em folhas por grupo; o título do grupo em frase, sem caixa alta espaçada (Hallmark 67).
 */
export default async function MorePage({ searchParams }: PageProps<'/mais'>) {
  const { mes } = await searchParams;
  const params = new URLSearchParams(typeof mes === 'string' ? { mes } : {});

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Mais" />
      {MORE_GROUPS.map((group) => (
        <ListGroup key={group.title} aria-label={group.title} title={group.title}>
          {group.items.map(({ href, label, description, icon: Icon }) => (
            <ListRow
              key={href}
              href={withMonth(href, params)}
              icon={<Icon />}
              title={label}
              chevron
              detail={description ? [description] : undefined}
            />
          ))}
        </ListGroup>
      ))}
    </div>
  );
}
