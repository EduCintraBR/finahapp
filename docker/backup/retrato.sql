-- Retrato do banco de uma Família (psql -qtA -v data=AAAA-MM-DD): linhas de cada tabela e saldos. Usado pelo
-- backup.sh, no mesmo instante do dump, e pelo ensaio.sh no banco restaurado. A lista de tabelas vem do próprio banco.
\ir retrato-tabelas.sql
select set_config('finah.data_corte', :'data', false) as ignorado \gset
\ir saldos.sql
