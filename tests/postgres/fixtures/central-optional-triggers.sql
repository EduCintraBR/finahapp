CREATE FUNCTION "public"."invites_update_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user = 'finah_provisioner'
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RETURN NEW;
  END IF;
  IF current_user NOT IN ('finah_app', 'finah_admin') THEN
    RAISE EXCEPTION 'Mudança no convite não permitida.' USING ERRCODE = '42501';
  END IF;
  -- A marca da limpeza da conta é só do finah_provisioner.
  IF NEW.signup_deleted_at IS DISTINCT FROM OLD.signup_deleted_at THEN
    RAISE EXCEPTION 'Mudança no convite não permitida.' USING ERRCODE = '42501';
  END IF;
  -- Uso: só o app, uma vez, em convite que ainda vale. O de titular grava junto a conta criada; o de cônjuge, nunca.
  IF (NEW.used_at IS DISTINCT FROM OLD.used_at OR NEW.used_by_account_id IS DISTINCT FROM OLD.used_by_account_id)
     AND (current_user <> 'finah_app'
          OR OLD.used_at IS NOT NULL
          OR NEW.used_at IS DISTINCT FROM now()
          OR OLD.used_by_account_id IS NOT NULL
          OR (OLD.kind = 'titular') <> (NEW.used_by_account_id IS NOT NULL)
          OR OLD.revoked_at IS NOT NULL
          OR NEW.revoked_at IS NOT NULL
          OR OLD.expires_at <= clock_timestamp()) THEN
    RAISE EXCEPTION 'Mudança no convite não permitida.' USING ERRCODE = '42501';
  END IF;
  -- Revogação: uma vez, em convite não usado. O app revoga só o de cônjuge; o painel, só o de titular.
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
     AND (OLD.revoked_at IS NOT NULL
          OR OLD.used_at IS NOT NULL
          OR NEW.used_at IS NOT NULL
          OR (OLD.kind = 'titular') <> (current_user = 'finah_admin')) THEN
    RAISE EXCEPTION 'Mudança no convite não permitida.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION "public"."provision_retries_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user = 'finah_provisioner'
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RETURN NEW;
  END IF;
  -- O app pede em nome de uma conta com vínculo ativo naquela Família; o painel, em nome de quem opera.
  IF current_user = 'finah_app' AND EXISTS (
       SELECT 1 FROM public.memberships m
        WHERE m.account_id = NEW.requested_by_account_id
          AND m.household_id = NEW.household_id
          AND m.left_at IS NULL
     ) THEN
    RETURN NEW;
  END IF;
  IF current_user = 'finah_admin' AND NEW.requested_by_admin_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Pedido de nova tentativa não permitido.' USING ERRCODE = '42501';
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."invites_update_guard"(), "public"."provision_retries_guard"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "invites_update_guard" BEFORE UPDATE ON "invites" FOR EACH ROW EXECUTE FUNCTION "public"."invites_update_guard"();--> statement-breakpoint
CREATE TRIGGER "provision_retries_guard" BEFORE INSERT ON "provision_retries" FOR EACH ROW EXECUTE FUNCTION "public"."provision_retries_guard"();
