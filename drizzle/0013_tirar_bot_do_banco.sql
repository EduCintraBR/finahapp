-- destrutiva-aprovada: EDU-39
-- EDU-39 (T3b): tira do banco o que sobrou do bot do Telegram. O código não usa mais esses itens desde a
-- EDU-19 (T3a, migração 0012). SQL escrito à mão (`drizzle-kit generate --custom`): o snapshot 0012 já não tem
-- esses itens, então o generate comum não gera os DROP.
-- Sem CASCADE e sem IF EXISTS: se algo depender de um item, ou se um item faltar, a migração falha.
-- Ficam: categories.bot_aliases (a importação de extrato usa) e o valor BOT de entry_source (o histórico usa).
DROP TABLE "bot_messages";--> statement-breakpoint
DROP TYPE "public"."bot_message_type";--> statement-breakpoint
DROP TYPE "public"."bot_message_status";--> statement-breakpoint
ALTER TABLE "credit_cards" DROP COLUMN "bot_aliases";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "telegram_user_id";
