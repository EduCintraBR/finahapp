-- Ids de public.users, um por linha. Antes de ler, confere no catálogo que ela é uma tabela comum, com id do tipo uuid:
-- uma view, uma regra por linha ou um tipo próprio poderiam mostrar ids que não são os da tabela.
select exists (
  select 1
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  join pg_catalog.pg_attribute a on a.attrelid = c.oid
  where n.nspname = 'public' and c.relname = 'users' and c.relkind = 'r' and not c.relrowsecurity
    and a.attname = 'id' and not a.attisdropped and a.atttypid = 'pg_catalog.uuid'::pg_catalog.regtype
) as tabela_comum \gset
\if :tabela_comum
select id from public.users order by id;
\else
\echo estrutura
\endif
