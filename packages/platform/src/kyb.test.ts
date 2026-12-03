import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, type PrismaClient } from "@certa/db";
import { startKyb, syncKyb, type KybChecks } from "./index.js";

config({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const T0 = new Date("2026-12-03T10:00:00.000Z");

/** A provider whose verdicts the test sets. */
function provider() {
  const verdicts = new Map<string, string>();
  const checks: KybChecks = {
    async startCheck(i) {
      const caseId = `case-${i.customerId}`;
      verdicts.set(caseId, "kyb_pending");
      return { caseId, status: "kyb_pending" };
    },
    async getCase(id) {
      return { status: verdicts.get(id) ?? "kyb_pending" };
    },
  };
  return {
    checks,
    decide: (customerId: string, v: string) => verdicts.set(`case-${customerId}`, v),
  };
}

describe.skipIf(!url)("KYB", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  let orgId: string;
  beforeAll(async () => {
    db = createDb(url!);
    const org = await db.organisation.create({
      data: { name: "KYB test", mode: "test", partnerId: `0x${randomBytes(32).toString("hex")}` },
    });
    orgId = org.id;
  });
  afterAll(() => db.$disconnect());

  const customer = (wallets: string[], managedWallet: string | null = null) =>
    db.customer.create({
      data: {
        organisationId: orgId,
        mode: "test",
        name: "Acme",
        country: "DE",
        wallets,
        managedWallet,
      },
    });
  const A = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
  const B = "0x0000000000000000000000000000000000000B0b";

  it("approves on-chain first, then marks the customer approved and sends the event", async () => {
    const p = provider();
    const c = await customer([A], B);
    const started = await startKyb(db, p.checks, c, { company: "Acme GmbH", country: "DE" }, T0);
    expect(started.status).toBe("pending");
    // Asking again returns the same check, not a second one.
    const again = await startKyb(
      db,
      p.checks,
      await db.customer.findUniqueOrThrow({ where: { id: c.id } }),
      { company: "Acme GmbH", country: "DE" },
      T0,
    );
    expect(again.status).toBe("pending");
    expect(await db.kybCase.count({ where: { customerId: c.id } })).toBe(1);

    const sent: string[][] = [];
    const deps = {
      db,
      checks: p.checks,
      now: () => T0,
      approveOnChain: async (a: string[]) => (sent.push(a), `0x${"ab".repeat(32)}`),
    };
    await syncKyb(deps);
    expect(sent).toEqual([]); // still pending at the provider
    p.decide(c.id, "approved");

    // The chain call fails: nothing is marked, the case is reported, and the next pass retries it.
    let fail = true;
    const kase = await db.kybCase.findFirstOrThrow({ where: { customerId: c.id } });
    const failing = await syncKyb({
      ...deps,
      approveOnChain: async (a) => {
        if (fail) throw new Error("rpc down");
        return deps.approveOnChain(a);
      },
    });
    expect(failing.failed).toContain(kase.id);
    expect((await db.customer.findUniqueOrThrow({ where: { id: c.id } })).kybStatus).toBe(
      "pending",
    );
    fail = false;

    await syncKyb(deps);
    expect(sent.at(-1)).toEqual([A, B]);
    const after = await db.customer.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.kybStatus).toBe("approved");
    const events = await db.event.findMany({
      where: { organisationId: orgId, type: "customer.kyb_updated" },
    });
    const mine = events.filter((e) => (e.data as { id: string }).id === c.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.data).toMatchObject({ id: c.id, kybStatus: "approved", wallets: [A] });

    // A second pass does nothing.
    const n = sent.length;
    expect(await syncKyb(deps)).toMatchObject({ onchain: 0 });
    expect(sent.length).toBe(n);
  });

  it("marks a rejected customer and never touches the chain", async () => {
    const p = provider();
    const c = await customer([A]);
    await startKyb(db, p.checks, c, { company: "Shady Ltd", country: "GB" }, T0);
    p.decide(c.id, "rejected");
    const sent: string[][] = [];
    await syncKyb({
      db,
      checks: p.checks,
      now: () => T0,
      approveOnChain: async (a) => (sent.push(a), "0x"),
    });
    expect(sent).toEqual([]);
    expect((await db.customer.findUniqueOrThrow({ where: { id: c.id } })).kybStatus).toBe(
      "rejected",
    );
    const again = await startKyb(
      db,
      p.checks,
      await db.customer.findUniqueOrThrow({ where: { id: c.id } }),
      { company: "Shady Ltd", country: "GB" },
      T0,
    );
    expect(again.status).toBe("rejected"); // not restarted
    expect(await db.kybCase.count({ where: { customerId: c.id } })).toBe(1);
  });

  it("carries on past a case that fails, and reports it", async () => {
    const p = provider();
    const broken = await customer([A]);
    const fine = await customer([B]);
    const lookupFails = await customer([A]);
    for (const c of [broken, fine, lookupFails]) {
      await startKyb(db, p.checks, c, { company: "Acme GmbH", country: "DE" }, T0);
    }
    p.decide(broken.id, "approved");
    p.decide(fine.id, "approved");
    const caseOf = async (customerId: string) =>
      (await db.kybCase.findFirstOrThrow({ where: { customerId } })).id;
    const logged: unknown[] = [];
    const sent: string[][] = [];
    const r = await syncKyb({
      db,
      checks: {
        ...p.checks,
        async getCase(id) {
          if (id === `case-${lookupFails.id}`) throw new Error("provider down");
          return p.checks.getCase(id);
        },
      },
      now: () => T0,
      approveOnChain: async (a) => {
        if (a.includes(A)) throw new Error("setKyb reverted");
        sent.push(a);
        return `0x${"cd".repeat(32)}`;
      },
      log: { warn: (detail) => logged.push(detail) },
    });
    expect(r.failed).toEqual(
      expect.arrayContaining([await caseOf(broken.id), await caseOf(lookupFails.id)]),
    );
    expect(r.failed).not.toContain(await caseOf(fine.id));
    expect(sent).toContainEqual([B]);
    expect((await db.customer.findUniqueOrThrow({ where: { id: fine.id } })).kybStatus).toBe(
      "approved",
    );
    expect((await db.customer.findUniqueOrThrow({ where: { id: broken.id } })).kybStatus).toBe(
      "pending",
    );
    expect(logged).toContainEqual(
      expect.objectContaining({ caseId: await caseOf(broken.id), error: "setKyb reverted" }),
    );
    // Leave nothing half done in the shared database: the next pass puts the broken case
    // on-chain, and the case whose lookup failed is closed.
    await db.kybCase.updateMany({
      where: { customerId: lookupFails.id },
      data: { status: "rejected" },
    });
    const retry = await syncKyb({
      db,
      checks: p.checks,
      now: () => T0,
      approveOnChain: async () => `0x${"cd".repeat(32)}`,
    });
    expect(retry.failed).toEqual([]);
    expect((await db.customer.findUniqueOrThrow({ where: { id: broken.id } })).kybStatus).toBe(
      "approved",
    );
  });

  it("records who started the check: the acting principal, or the customer by default", async () => {
    const p = provider();
    const c = await customer([A]);
    await startKyb(db, p.checks, c, { company: "Acme GmbH", country: "DE" }, T0, {
      organisationId: orgId,
      mode: "test",
      scopes: new Set(["admin"]),
      actor: { kind: "user", id: "u1", email: "ops@certa.test" },
      onBehalfOf: true,
    });
    const [log] = await db.auditLog.findMany({
      where: { action: "kyb.started", target: `customer:${c.id}` },
    });
    expect(log!.actor).toBe(`user:ops@certa.test on behalf of organisation:${orgId}`);

    const plain = await customer([A]);
    await startKyb(db, p.checks, plain, { company: "Acme GmbH", country: "DE" }, T0);
    const [byDefault] = await db.auditLog.findMany({
      where: { action: "kyb.started", target: `customer:${plain.id}` },
    });
    expect(byDefault!.actor).toBe(`customer:${plain.id}`);
  });
});
