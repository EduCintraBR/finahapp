import { Bath, Boxes, Droplets, Pill, Shirt, SprayCan, Wheat, type LucideIcon } from 'lucide-react';
import { formatDateBR, type ISODate } from '@/domain/dates';
import type { ExpiryLevel } from '@/domain/stock/quantity';
import { Tag } from '@/components/ui/tag';

/** Ícones das categorias da Casa (nome do Lucide em stock_categories.icon); desconhecido → caixas. */
const ICONS: Record<string, LucideIcon> = {
  bath: Bath,
  droplets: Droplets,
  pill: Pill,
  shirt: Shirt,
  'spray-can': SprayCan,
  wheat: Wheat,
};

export function StockCategoryIcon({ name, className }: { name: string | null; className?: string }) {
  const Icon = (name && ICONS[name]) || Boxes;
  return <Icon className={className} aria-hidden />;
}

export type ExpiryKind = 'EXPIRY' | 'REPLACE_BY';

/** O que o selo diz: validade ("Vence"/"Venceu") ou, na água estocada, "Trocar até"/"Trocar desde" (D85). */
export function expiryWord(kind: ExpiryKind, level: ExpiryLevel): string {
  if (kind === 'REPLACE_BY') return level === 'expired' ? 'Trocar desde' : 'Trocar até';
  return level === 'expired' ? 'Venceu' : 'Vence';
}

/**
 * Validade como fato da linha (DESIGN.md §8, Tag sempre com texto): vencido em `late` (perigo cheio), vencendo em 30
 * dias no fio (`neutral`, como "Perto do limite", sem amarelo) e em dia como texto simples, sem tag. Devolve `null`
 * sem data, para a lista de fatos não deixar vírgula sobrando.
 */
export function expiryTag(date: ISODate | null, level: ExpiryLevel | null, kind: ExpiryKind = 'EXPIRY') {
  if (!date || !level) return null;
  const text = `${expiryWord(kind, level)} ${formatDateBR(date)}`;
  if (level === 'ok') return <span key="expiry">{text}</span>;
  return (
    <Tag key="expiry" tone={level === 'expired' ? 'late' : 'neutral'}>
      {text}
    </Tag>
  );
}

/** Conferência periódica (D85): quando a data chegou, "Conferir dd/mm/aaaa" no fio; antes, só o texto. */
export function checkTag(date: ISODate | null, due: boolean) {
  if (!date) return null;
  if (!due) return <span key="check">Conferir em {formatDateBR(date)}</span>;
  return (
    <Tag key="check" tone="neutral">
      Conferir {formatDateBR(date)}
    </Tag>
  );
}

/** Abaixo do estoque mínimo: "Acabando" no fio (sem amarelo, como "Perto do limite"). */
export function lowTag() {
  return (
    <Tag key="low" tone="neutral">
      Acabando
    </Tag>
  );
}
