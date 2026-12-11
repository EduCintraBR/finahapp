-- Retrato do banco (psql -qtA -v data=AAAA-MM-DD): linhas de cada tabela e saldos. Usado pelo backup.sh, no mesmo
-- instante do dump, e pelo ensaio.sh no banco restaurado. A lista de tabelas vem do próprio banco.
select format('select %L || count(*) from only %I.%I', 'tabela ' || n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and c.relpersistence <> 't' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
order by n.nspname, c.relname
\gexec
select set_config('finah.data_corte', :'data', false) as ignorado \gset
\ir saldos.sql
