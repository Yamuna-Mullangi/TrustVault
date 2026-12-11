-- =============================================================================
-- TrustVault: Hardening `public.audit_logs` as an Append-Only Table
-- =============================================================================
-- Run these commands as the PostgreSQL table owner / administrator (SQL_ADMIN_USER)
-- AFTER pushing the Drizzle schema (`drizzle-kit push`).
--
-- Prerequisites: create a dedicated, non-superuser runtime role (`SQL_USER`, e.g.
-- `trustvault_app`) that does NOT own `public.audit_logs`:
--   CREATE ROLE trustvault_app LOGIN PASSWORD '<strong-runtime-password>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
--
-- Replace `trustvault_app` below if your `SQL_USER` role has a different name.
-- =============================================================================

-- 1. Grant schema usage and standard CRUD on operational tables to the runtime role.
GRANT USAGE ON SCHEMA public TO trustvault_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users, public.documents, public.shares TO trustvault_app;

-- 2. Revoke all destructive and mutating privileges on `public.audit_logs`
--    from PUBLIC and from the runtime application role.
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM trustvault_app;

-- 3. Grant ONLY append-only privileges (SELECT + INSERT) on `public.audit_logs`
--    plus sequence usage so INSERT can allocate monotonic `seq` values.
GRANT SELECT, INSERT ON TABLE public.audit_logs TO trustvault_app;
GRANT USAGE, SELECT ON SEQUENCE public.audit_logs_seq_seq TO trustvault_app;

-- 4. Defense-in-depth triggers: block UPDATE, DELETE, and TRUNCATE even for
--    privileged/owner roles via PostgreSQL triggers.
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % operations are prohibited', TG_OP
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_audit_log_mutation ON public.audit_logs;
DROP TRIGGER IF EXISTS trg_prevent_audit_log_truncate ON public.audit_logs;

CREATE TRIGGER trg_prevent_audit_log_mutation
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW
EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE TRIGGER trg_prevent_audit_log_truncate
BEFORE TRUNCATE ON public.audit_logs
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_audit_log_mutation();
