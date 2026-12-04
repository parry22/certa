/**
 * Database access for WeaveOS services (Prisma 7 with the node-postgres driver adapter).
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";

export function createDb(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

/** Cheap connectivity probe for /health endpoints. */
export async function pingDb(db: PrismaClient): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export interface DbRole {
  user: string;
  superuser: boolean;
  /** The login owns the tables (or is a member of the owner), so it could disable triggers. */
  ownsTables: boolean;
}

export async function dbRole(db: PrismaClient): Promise<DbRole> {
  const [r] = await db.$queryRaw<DbRole[]>`
    SELECT current_user::text AS "user",
           r.rolsuper AS superuser,
           EXISTS (
             SELECT 1 FROM pg_tables t
             WHERE t.schemaname = 'public' AND pg_has_role(current_user, t.tableowner, 'USAGE')
           ) AS "ownsTables"
    FROM pg_roles r WHERE r.rolname = current_user`;
  if (!r) throw new Error("Could not read the database role");
  return r;
}

/** Environments where services must connect as a certa_app login, never the owner. */
const APP_ROLE_REQUIRED = new Set(["staging", "production"]);

/**
 * Refuse to start in staging or production as the table owner or a superuser: either could
 * disable the append-only triggers. Local and sandbox may use the owner (one URL for both).
 */
export async function requireAppRole(db: PrismaClient, env: string): Promise<void> {
  if (!APP_ROLE_REQUIRED.has(env)) return;
  const r = await dbRole(db);
  if (r.superuser || r.ownsTables) {
    throw new Error(
      `DATABASE_URL connects as "${r.user}", which ${r.superuser ? "is a superuser" : "owns the tables"}. ` +
        `In ${env} the services must use a certa_app login (packages/db/scripts/app-login.sql); ` +
        "migrations use MIGRATE_DATABASE_URL.",
    );
  }
}
