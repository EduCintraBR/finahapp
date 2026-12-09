import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { CASA_MORE_GROUPS } from '@/components/layout/nav-items';
import { ListGroup, ListRow } from '@/components/ui/list-row';

export const metadata: Metadata = { title: 'Mais' };

/** "Mais" da Casa (celular): cadastros, a volta para as Finanças e os ajustes (no desktop, na sidebar). */
export default function CasaMorePage() {
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Mais" />
      {CASA_MORE_GROUPS.map((group) => (
        <ListGroup key={group.title} title={group.title} aria-label={group.title}>
          {group.items.map(({ href, label, description, icon: Icon }) => (
            <ListRow
              key={href}
              href={href}
              icon={<Icon aria-hidden />}
              title={label}
              chevron
              detail={[description]}
            />
          ))}
        </ListGroup>
      ))}
    </div>
  );
}
