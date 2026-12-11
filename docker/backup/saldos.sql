-- Saldos com a regra do app: conta (src/db/queries/balance.ts) e carteira de benefícios (src/server/wallet-balance.ts).
-- tests/acceptance/restore-drill.test.ts compara este arquivo com as duas. Exige finah.data_corte = dia do backup.
select 'conta ' || a.id || ' ' || (a.opening_balance_cents + coalesce(sum(case
    when t.kind in ('INCOME','TRANSFER_IN','ADJUSTMENT_IN') then t.amount_cents else -t.amount_cents end), 0))
from public.bank_accounts a
left join public.transactions t on t.bank_account_id = a.id and t.status = 'POSTED' and t.deleted_at is null
  and t.posted_date <= current_setting('finah.data_corte')::date
group by a.id
union all
select 'carteira ' || w.id || ' ' || coalesce(sum(case when t.kind = 'INCOME' then t.amount_cents else -t.amount_cents end), 0)
from public.benefit_wallets w
left join public.transactions t on t.benefit_wallet_id = w.id and t.status = 'POSTED' and t.deleted_at is null
group by w.id
order by 1;
