ALTER TABLE "accounts" ADD CONSTRAINT "accounts_email_lower" CHECK ("accounts"."email" = lower("accounts"."email"));--> statement-breakpoint
ALTER TABLE "admin_users" ADD CONSTRAINT "admin_users_email_lower" CHECK ("admin_users"."email" = lower("admin_users"."email"));--> statement-breakpoint
ALTER TABLE "deletion_requests" ADD CONSTRAINT "deletion_requests_execute_after" CHECK ("deletion_requests"."execute_after" > "deletion_requests"."requested_at");--> statement-breakpoint
-- Travas por papel (EDU-80). Painel, provisioner e superusuário passam direto. Qualquer outro papel (o app, ou
-- quem herdar dele) fica preso às regras abaixo. As funções não são SECURITY DEFINER: rodam como quem grava.
-- Ações de FK (SET NULL/CASCADE) rodam como o dono da tabela e também passam direto.
-- Catálogo sempre com esquema e pg_temp por último no search_path (recomendação da documentação do Postgres).
CREATE FUNCTION "public"."accounts_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user IN ('finah_admin', 'finah_provisioner')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RETURN NEW;
  END IF;
  -- Conta nasce ativa; o app nunca bloqueia nem desbloqueia (só o painel). Ele só vai de active a leaving e volta.
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      RAISE EXCEPTION 'Status de conta não permitido.' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND 'blocked' IN (OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Status de conta não permitido.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION "public"."invites_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user IN ('finah_admin', 'finah_provisioner')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RETURN NEW;
  END IF;
  -- Convite de titular (Família nova) é só do painel; o app só convida o cônjuge, em nome de uma conta.
  IF NEW.kind <> 'conjuge' OR NEW.created_by_admin_id IS NOT NULL THEN
    RAISE EXCEPTION 'Convite não permitido.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION "public"."deletion_requests_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user IN ('finah_admin', 'finah_provisioner')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RETURN NEW;
  END IF;
  -- O app só abre o pedido (pending) e só pode cancelá-lo. Aprovar e concluir é do painel e do job.
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.done_at IS NOT NULL OR NEW.proof IS NOT NULL THEN
      RAISE EXCEPTION 'Pedido de exclusão não permitido.' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT (OLD.status = 'pending' AND NEW.status = 'cancelled')
        OR NEW.done_at IS DISTINCT FROM OLD.done_at
        OR NEW.proof IS DISTINCT FROM OLD.proof
        OR NEW.execute_after IS DISTINCT FROM OLD.execute_after THEN
    RAISE EXCEPTION 'Mudança no pedido de exclusão não permitida.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."accounts_guard"(), "public"."invites_guard"(), "public"."deletion_requests_guard"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "accounts_guard" BEFORE INSERT OR UPDATE ON "accounts" FOR EACH ROW EXECUTE FUNCTION "public"."accounts_guard"();--> statement-breakpoint
CREATE TRIGGER "invites_guard" BEFORE INSERT ON "invites" FOR EACH ROW EXECUTE FUNCTION "public"."invites_guard"();--> statement-breakpoint
CREATE TRIGGER "deletion_requests_guard" BEFORE INSERT OR UPDATE ON "deletion_requests" FOR EACH ROW EXECUTE FUNCTION "public"."deletion_requests_guard"();
