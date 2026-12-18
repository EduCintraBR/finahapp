-- Contagem de linhas de cada tabela do banco (usado pelo retrato da Família e pelo retrato do central).
select pg_catalog.format('select %L || count(*) from only %I.%I', 'tabela ' || n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and c.relpersistence <> 't' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
order by n.nspname, c.relname
\gexec
