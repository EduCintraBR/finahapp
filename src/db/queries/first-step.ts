/**
 * O que o Início precisa saber da Família nova (EDU-106). Só leitura, sem migração.
 * - `empty`: nenhum lançamento feito por pessoa, manual ou importado. O que o app gera sozinho (fixos, créditos,
 *   ajustes) e o parcelamento antigo do cadastro não contam. O apagado conta: quem já lançou não volta ao começo.
 * - `balanceConfirmed`: alguém já salvou o saldo inicial da conta principal (todo salvar grava `audit_log`).
 */
import { sql } from 'drizzle-orm';
import type { FirstStepFacts } from '@/domain/first-step';
import type { AnyDB } from '../client';
import { rows } from './reports';

export async function firstStepFacts(db: AnyDB): Promise<FirstStepFacts> {
  const [row] = await rows<FirstStepFacts>(
    db,
    sql`select
          not exists (
            select 1 from transactions t where t.source in ('MANUAL', 'BOT', 'IMPORT')
          ) as "empty",
          exists (
            select 1 from audit_log l
            join bank_accounts a on a.id = l.entity_id and a.is_primary and a.archived_at is null
            where l.entity = 'bank_accounts' and l.action = 'UPDATE'
          ) as "balanceConfirmed",
          exists (select 1 from credit_cards c where c.kind = 'CARD') as "hasCard",
          exists (select 1 from recurring_templates) as "hasRecurring"`,
  );
  return row!;
}
