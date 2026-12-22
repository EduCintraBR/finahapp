-- EDU-162: guarda quando cada pessoa viu o tour guiado. Nulo = ainda não viu.
-- Nome provisório: o número sai no dia da entrada, depois da 0013 do #243 e do que a fase 1 trouxer.
-- Coluna nula e sem default: o código anterior não lê nem grava a coluna, então segue funcionando com ela.
ALTER TABLE "users" ADD COLUMN "tour_visto_em" timestamp with time zone;--> statement-breakpoint
-- Quem já existe não vê o tour. Família nova roda esta migração com a tabela vazia: a pessoa criada depois nasce nula.
-- Só toca linhas ainda nulas, para rodar de novo sem mudar nada.
UPDATE "users" SET "tour_visto_em" = now() WHERE "tour_visto_em" IS NULL;
