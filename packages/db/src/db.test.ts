import { afterAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, pingDb } from "./index.js";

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
});
