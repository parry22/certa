-- A non-owner role for the services. The owner (the role migrations run as) can disable
-- triggers, truncate and drop; `certa_app` can only read and write rows, and only in the ways
-- the code does. Append-only tables get INSERT and SELECT only, so the triggers are a second
-- line of defence rather than the only one.
--
-- certa_app cannot log in. Each environment creates its own login that is a member of it
-- (packages/db/scripts/app-login.sql) and points the services' DATABASE_URL at that login;
-- migrations keep running as the owner (MIGRATE_DATABASE_URL).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'certa_app') THEN
    CREATE ROLE certa_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO certa_app;

-- Read and write rows. No DELETE or TRUNCATE anywhere: the services never delete.
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO certa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO certa_app;

-- Tables a future migration creates get the same grants (UPDATE is revoked per table below
-- for append-only ones; a new append-only table must revoke it in its own migration).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO certa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO certa_app;

-- Append-only: insert and read only.
REVOKE UPDATE ON audit_log, quote, pricing_param_version, chain_event, hedge_fill,
  hedge_position, funding_payment, margin_transfer, ledger_entry FROM certa_app;

-- Migration history belongs to the owner. (Prisma's shadow database has no history table.)
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON _prisma_migrations FROM certa_app;
  END IF;
END
$$;
