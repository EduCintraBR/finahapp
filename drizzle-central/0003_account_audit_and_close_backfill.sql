CREATE TABLE "account_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" uuid NOT NULL,
	"action" varchar(60) NOT NULL,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "account_audit_account_idx" ON "account_audit" USING btree ("account_id");--> statement-breakpoint
-- EDU-82 (A1): fecha definitivamente a cópia de `users` → `accounts` ao subir o login pelo central.
INSERT INTO "central_meta" ("key") VALUES ('backfill_closed') ON CONFLICT ("key") DO NOTHING;