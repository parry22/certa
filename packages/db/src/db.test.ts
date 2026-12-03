import { afterAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, dbRole, pingDb, requireAppRole } from "./index.js";

config({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

// Integration test: needs `pnpm infra:up`. Skipped when no database is configured.
// A real connection can take several seconds while the whole repo builds in parallel (seen
// at ~12 s under `turbo run build test`), so these tests get a longer timeout than unit tests.
describe.skipIf(!url)("database", { timeout: 30_000 }, () => {
  const db = createDb(url ?? "");
  afterAll(() => db.$disconnect());

  it("connects", async () => {
    expect(await pingDb(db)).toBe(true);
  });

  it("keeps audit_log append-only", async () => {
    const row = await db.auditLog.create({
      data: {
        actor: "test",
        action: "phase0.check",
        target: "audit_log",
        reason: "append-only test",
      },
    });
    await expect(
      db.auditLog.update({ where: { id: row.id }, data: { reason: "x" } }),
    ).rejects.toThrow(/append-only/);
    await expect(db.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });

  it("blocks TRUNCATE on every append-only table", async () => {
    for (const table of ["audit_log", "quote", "pricing_param_version"]) {
      await expect(db.$executeRawUnsafe(`TRUNCATE ${table}`), table).rejects.toThrow(/append-only/);
    }
  });

  describe("the certa_app role", () => {
    const ROLLBACK = new Error("rollback");
    /** Run `sql` as certa_app inside a transaction that is always rolled back. */
    const asApp = (sql: string) =>
      db
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL ROLE certa_app");
          await tx.$executeRawUnsafe(sql);
          throw ROLLBACK;
        })
        .catch((e: unknown) => {
          if (e === ROLLBACK) return "ok";
          throw e;
        });

    it("can insert rows", async () => {
      expect(
        await asApp(
          "INSERT INTO audit_log (id, actor, action, target, reason) " +
            "VALUES (gen_random_uuid(), 'test', 'role.check', 'audit_log', 'app role test')",
        ),
      ).toBe("ok");
      expect(
        await asApp(
          "INSERT INTO indexer_cursor (id, chain_id, block_number, updated_at) " +
            "VALUES ('role-test', 1, 1, now()) " +
            "ON CONFLICT (id) DO UPDATE SET block_number = 2",
        ),
      ).toBe("ok");
      expect(
        await asApp(
          "INSERT INTO site_interest (id, kind, email) " +
            "VALUES (gen_random_uuid(), 'demo', 'role-test@example.com')",
        ),
      ).toBe("ok");
      expect(await asApp("SELECT id FROM site_interest LIMIT 1")).toBe("ok");
    });

    it("can delete expired idempotency records, and nothing else", async () => {
      expect(await asApp("DELETE FROM idempotency_key WHERE expires_at < now()")).toBe("ok");
    });

    it.each([
      ["update an append-only table", "UPDATE audit_log SET reason = 'x'"],
      ["update the ledger", "UPDATE ledger_entry SET amount = 0"],
      ["update the event log", "UPDATE event SET type = 'x'"],
      ["delete a customer", "DELETE FROM customer"],
      ["edit a waitlist or demo request", "UPDATE site_interest SET email = 'x'"],
      ["delete", "DELETE FROM lock"],
      ["truncate", "TRUNCATE risk_event"],
      ["disable a trigger", "ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update_delete"],
      ["drop a table", "DROP TABLE quote"],
      ["read migration history", "SELECT * FROM _prisma_migrations"],
    ])("cannot %s", async (_what, sql) => {
      await expect(asApp(sql)).rejects.toThrow(/permission denied|must be owner/);
    });
  });

  it("refuses the owner in staging and production only", async () => {
    // The test database URL is the owner, as in local development.
    expect((await dbRole(db)).ownsTables).toBe(true);
    await expect(requireAppRole(db, "production")).rejects.toThrow(/certa_app login/);
    await expect(requireAppRole(db, "staging")).rejects.toThrow(/certa_app login/);
    await expect(requireAppRole(db, "local")).resolves.toBeUndefined();
    await expect(requireAppRole(db, "sandbox")).resolves.toBeUndefined();
  });
});
