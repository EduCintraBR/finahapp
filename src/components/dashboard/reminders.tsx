import { ChevronDown, ChevronRight } from 'lucide-react';
import { Sheet } from '@/components/dashboard/home-panels';
import { Amount } from '@/components/money/amount';
import { ListRow } from '@/components/ui/list-row';
import { Tag, type TagTone } from '@/components/ui/tag';
import type { ISODate } from '@/domain/dates';
import {
  reminderItemDue,
  type ReminderGroup,
  type ReminderGroupKey,
  type ReminderItem,
} from '@/domain/reminders';

const TONE: Record<ReminderGroupKey, TagTone> = { late: 'late', today: 'today', soon: 'neutral' };

/** Conta abre o lançamento (com volta para a Início); fatura abre a tela da fatura. */
const hrefOf = (i: ReminderItem) =>
  i.kind === 'invoice'
    ? `/cartoes/faturas/${i.id}`
    : `/lancamentos/${i.id}?voltar=${encodeURIComponent('/')}`;

const Name = ({ children }: { children: string }) => <span className="block truncate">{children}</span>;

/** Valor como pendente (como em Pendentes; oculto vira "R$ ••••") e a seta da linha. */
function Value({ cents, open = false }: { cents: number; open?: boolean }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <span className="flex items-center gap-2">
      <Amount cents={cents} direction="out" pending />
      <Icon
        className={
          open
            ? 'size-4 shrink-0 text-muted-foreground transition-transform duration-120 ease-concreto group-open:rotate-180'
            : 'size-4 shrink-0 text-muted-foreground'
        }
        aria-hidden
      />
    </span>
  );
}

/**
 * Lembretes da Início (EDU-61, desenho da EDU-62, DESIGN.md §6): até 3 linhas (atrasadas, vencem hoje, faturas em até
 * 3 dias). Uma linha de 1 item é o link do item; a de vários abre no lugar (`<details>` nativo) a lista daquele grupo.
 * Sem nada a avisar, não ocupa espaço. Sem "Paguei": a baixa continua em Pendentes e na tela do item.
 */
export function Reminders({ groups, today }: { groups: ReminderGroup[]; today: ISODate }) {
  if (groups.length === 0) return null;
  return (
    <section aria-labelledby="lembretes" data-testid="reminders" className="mt-1">
      <h2 id="lembretes" className="sr-only">
        Lembretes
      </h2>
      <Sheet>
        <ul className="divide-y [&_li>a]:min-h-14 [&_li>a]:py-1">
          {groups.map((g) => {
            const tag = (
              <Tag key="tag" tone={TONE[g.key]}>
                {g.tag}
              </Tag>
            );
            if (g.items.length === 1)
              return (
                <ListRow
                  key={g.key}
                  data-testid={`reminder-${g.key}`}
                  href={hrefOf(g.items[0]!)}
                  title={<Name>{g.title}</Name>}
                  detail={[tag]}
                  value={<Value cents={g.totalCents} />}
                />
              );
            return (
              <li key={g.key} data-testid={`reminder-${g.key}`}>
                <details className="group">
                  <summary className="flex min-h-14 min-w-0 cursor-pointer list-none items-center gap-3 px-4 py-1 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 [&::-webkit-details-marker]:hidden">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-base font-[550]">{g.title}</span>
                      <span className="flex text-meta">{tag}</span>
                    </span>
                    <span className="shrink-0 text-right text-base">
                      <Value cents={g.totalCents} open />
                    </span>
                  </summary>
                  <ul className="mb-2 ml-4 divide-y border-l border-rule-strong">
                    {g.items.map((i) => (
                      <ListRow
                        key={i.id}
                        href={hrefOf(i)}
                        title={<Name>{i.name}</Name>}
                        detail={[reminderItemDue(i, today)]}
                        value={<Value cents={i.cents} />}
                      />
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      </Sheet>
    </section>
  );
}
