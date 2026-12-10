-- EDU-19 (T3a): o schema.ts deixou de conhecer bot_messages, os tipos bot_message_type e bot_message_status,
-- credit_cards.bot_aliases e users.telegram_user_id. Nada sai do banco nesta migração (regra das duas fases):
-- a versão anterior do app ainda usa essas colunas. O snapshot 0012 já descreve o schema novo, então o
-- próximo db:generate não repete a mudança. A remoção no banco vem numa migração nova da EDU-39 (T3b).
SELECT 1;
