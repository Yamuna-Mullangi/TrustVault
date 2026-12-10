-- =============================================================================
-- TrustVault: Hardening `public.audit_logs` as an Append-Only Table
-- =============================================================================
-- Run these commands as a PostgreSQL database administrator (e.g. SQL_ADMIN_USER)
-- replacing `trustvault_app` with your runtime application database role
-- (the value of `SQL_USER`).
-- =============================================================================

-- 1. Revoke all destructive and mutating table privileges from the app role
--    (and from PUBLIC, in case default grants exist).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM trustvault_app;

-- 2. Explicitly grant only append-only privileges (SELECT + INSERT) to the app role.
GRANT SELECT, INSERT ON TABLE public.audit_logs TO trustvault_app;

-- 3. Grant sequence usage so INSERT can allocate monotonic `seq` values.
GRANT USAGE, SELECT ON SEQUENCE public.audit_logs_seq_seq TO trustvault_app;

-- 4. Optional defense-in-depth: block UPDATE/DELETE even for privileged roles
--    via a PostgreSQL trigger.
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

CREATE TRIGGER trg_prevent_audit_log_mutation
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW
EXECUTE FUNCTION public.prevent_audit_log_mutation();
