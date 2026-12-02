-- Create the services' login for one environment: a member of certa_app (see the
-- 20261203000000_app_role migration), so it has exactly the app grants and owns nothing.
-- Run as the owner, after `pnpm db:deploy`:
--
--   psql "$MIGRATE_DATABASE_URL" -v login=certa_svc -v password="$(openssl rand -hex 24)" \
--     -f packages/db/scripts/app-login.sql
--
-- Then set the services' DATABASE_URL to postgresql://certa_svc:<password>@host/db.
-- Keep the password in the environment's secret store, never in the repo.
CREATE ROLE :"login" LOGIN PASSWORD :'password' IN ROLE certa_app;
