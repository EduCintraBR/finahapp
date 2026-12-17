/**
 * Família vazia (EDU-106): nenhum lançamento feito por pessoa, manual ou importado. O que o app gera sozinho (fixos,
 * créditos, ajustes) e o parcelamento antigo do cadastro não contam. O apagado conta: quem já lançou não volta ao
 * primeiro passo. Só leitura, sem migração; para no primeiro lançamento que achar.
 */
import { sql } from 'drizzle-orm';
import type { AnyDB } from '../client';
import { rows } from './reports';

export async function isHouseholdEmpty(db: AnyDB): Promise<boolean> {
  const [row] = await rows<{ empty: boolean }>(
    db,
    sql`select not exists (
          select 1 from transactions t where t.source in ('MANUAL', 'BOT', 'IMPORT')
        ) as empty`,
  );
  return row!.empty;
}
