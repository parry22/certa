import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import type { Hex } from "viem";
import { RESUME_AFTER_MS, runDueRules } from "../hedge-rules/runner.js";
import { minRuleTenor } from "./hedge-rules.js";
import { conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe.skipIf(!url)("/v1 hedge rules", { timeout: 120_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let managedId: string;
  let plainId: string;

  beforeAll(async () => {
    h = harness();
    p = await h.partner();
    const mk = async (managedWallet: boolean) =>
      (
        await h.post(
          "/v1/customers",
          { name: "Acme", country: "DE", wallets: [WALLET], managedWallet },
          p.auth,
        )
      ).json();
    const m = await mk(true);
    const c = await mk(false);
    await h.db.customer.updateMany({
      where: { id: { in: [m.id, c.id] } },
      data: { kybStatus: "approved" },
    });
    managedId = m.id;
    plainId = c.id;
  });
  afterAll(() => h.close());
  // Each test's rules stop with it, so the clock moved by one never fires another's.
  afterEach(async () => {
    await h.db.hedgeRule.updateMany({
      where: { organisationId: p.orgId, status: "active" },
      data: { status: "paused" },
    });
  });

  const rule = async (extra: Record<string, unknown> = {}) => {
    const res = await h.post(
      "/v1/hedge-rules",
      {
        customerId: managedId,
        name: "Payroll",
        pair: "USDC/EURC",
        side: "sell_base",
        amount: "10000000",
        amountCurrency: "USDC",
        hedgeBps: 7000,
        cadence: { type: "minutes", everyMinutes: 1 },
        tenorSeconds: minRuleTenor(h.config),
        ...extra,
      },
      p.auth,
    );
    expect(res.statusCode, res.body).toBe(201);
    return conforms("createHedgeRule", res);
  };

  const pass = () => runDueRules(h.hedgeRunner, { organisationId: p.orgId });
  const runsOf = async (id: string) =>
    conforms("listHedgeRuleRuns", await h.get(`/v1/hedge-rules/${id}/runs?limit=100`, p.auth))
      .data as Array<Record<string, string | number | boolean | null>>;
  /** Move the clock to the rule's next run (plus a second). */
  const toNextRun = async (id: string) => {
    const r = (await h.get(`/v1/hedge-rules/${id}`, p.auth)).json();
    const wait = Date.parse(r.nextRunAt) + 1_000 - h.clock.now().getTime();
    if (wait > 0) h.clock.advance(wait);
    return r;
  };
  const events = (type: string) =>
    h.db.event.findMany({
      where: { organisationId: p.orgId, type },
      orderBy: { createdAt: "asc" },
    });

  it("fires on schedule three times in a row: 70% of the payment, one lock each", async () => {
    const r = await rule();
    expect(r).toMatchObject({ status: "active", hedgeBps: 7000, execution: "managed" });
    // A new rule never starts in the past: its first run is due after now.
    expect(Date.parse(r.nextRunAt)).toBeGreaterThan(h.clock.now().getTime());
    expect(Date.parse(r.nextPaymentAt) - Date.parse(r.nextRunAt)).toBe(r.tenorSeconds * 1000);
    expect(await pass()).toMatchObject({ fired: 0 });

    const sendsBefore = h.sends.length;
    const fired: string[] = [];
    for (let i = 0; i < 3; i++) {
      const before = await toNextRun(r.id);
      expect(await pass()).toMatchObject({ fired: 1, refused: 0, failed: 0 });
      // Run again at once: the payment is not booked twice.
      expect(await pass()).toMatchObject({ fired: 0 });
      fired.push(before.nextPaymentAt);
    }
    expect(h.sends.length).toBe(sendsBefore + 3);

    const runs = (await runsOf(r.id)).reverse();
    expect(runs).toHaveLength(3);
    for (const [i, run] of runs.entries()) {
      expect(run).toMatchObject({
        outcome: "ok",
        trigger: "schedule",
        attempts: 1,
        targetAmount: "7000000",
        usdcNotional: "7000000",
        capped: false,
        paymentAt: fired[i],
        errorCode: null,
      });
      const lock = conforms("getLock", await h.get(`/v1/locks/${run.lockId}`, p.auth));
      expect(lock).toMatchObject({
        usdcNotional: "7000000",
        customerId: managedId,
        side: "sell_base",
        maturity: fired[i],
      });
      expect(lock.reference).toBe(
        `Payroll · ${fired[i]!.slice(0, 10)} ${fired[i]!.slice(11, 16)}Z`,
      );
    }
    // Consecutive payments, a minute apart.
    expect(Date.parse(fired[2]!) - Date.parse(fired[0]!)).toBe(2 * 60_000);
    const ev = (await events("hedge_rule.fired")).filter(
      (e) => (e.data as { ruleId: string }).ruleId === r.id,
    );
    expect(ev.map((e) => (e.data as { lockId: string }).lockId)).toEqual(runs.map((x) => x.lockId));
    const audits = await h.db.auditLog.count({
      where: { action: "hedge_rule.fired", actor: `hedge_rule:${r.id}` },
    });
    expect(audits).toBe(3);
  });

  it("never books a payment twice when keepers and run-next race for it", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 30 } });
    await toNextRun(r.id);
    const sendsBefore = h.sends.length;
    // Five keepers at once: one claims the payment, the others change nothing.
    const tallies = await Promise.all([pass(), pass(), pass(), pass(), pass()]);
    expect(tallies.reduce((n, t) => n + t.fired, 0)).toBe(1);
    expect(await runsOf(r.id)).toHaveLength(1);
    expect((await runsOf(r.id))[0]).toMatchObject({ outcome: "ok", attempts: 1 });
    expect(h.sends.length).toBe(sendsBefore + 1);

    // run-next racing keepers: whatever wins, each payment has one run and one lock at most.
    await toNextRun(r.id);
    await Promise.all([
      pass(),
      h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth),
      h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth),
      pass(),
    ]);
    const runs = await runsOf(r.id);
    const ok = runs.filter((x) => x.outcome === "ok");
    expect(new Set(runs.map((x) => x.paymentAt)).size).toBe(runs.length);
    expect(h.sends.length).toBe(sendsBefore + ok.length);
    expect(new Set(ok.map((x) => x.lockId)).size).toBe(ok.length);
  });

  it("records a refusal (the pause) once, never retries it, and carries on", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 30 } });
    await toNextRun(r.id);
    h.risk.paused = true;
    try {
      expect(await pass()).toMatchObject({ fired: 0, refused: 1 });
    } finally {
      h.risk.paused = false;
    }
    const [refused] = await runsOf(r.id);
    expect(refused).toMatchObject({
      outcome: "refused",
      errorCode: "LIMIT_EXCEEDED",
      lockId: null,
    });
    expect(refused!.reason).toMatch(/paused/i);
    const failed = await events("hedge_rule.failed");
    expect(failed.some((e) => (e.data as { id: string }).id === refused!.id)).toBe(true);

    h.clock.advance(RESUME_AFTER_MS + 60_000);
    expect(await pass()).toMatchObject({ fired: 0, refused: 0 });
    await toNextRun(r.id);
    expect(await pass()).toMatchObject({ fired: 1 });
    const runs = await runsOf(r.id);
    expect(runs.map((x) => x.outcome)).toEqual(["ok", "refused"]);
    await h.post(`/v1/hedge-rules/${r.id}`, { status: "paused" }, p.auth);
  });

  it("sizes a euro payment so the EURC leg is the hedged share (run-next)", async () => {
    const r = await rule({
      amountCurrency: "EURC",
      amount: "40000000",
      cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
      tenorSeconds: 30 * 86_400,
    });
    const res = await h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth);
    expect(res.statusCode, res.body).toBe(200);
    const run = conforms("runHedgeRuleNext", res);
    expect(run).toMatchObject({
      outcome: "ok",
      trigger: "sandbox",
      targetAmount: "28000000",
      amountCurrency: "EURC",
      paymentAt: r.nextPaymentAt,
    });
    const lock = (await h.get(`/v1/locks/${run.lockId}`, p.auth)).json();
    const eurc = BigInt(lock.receiveAmount);
    const gap = eurc > 28_000_000n ? eurc - 28_000_000n : 28_000_000n - eurc;
    expect(gap * 10_000n).toBeLessThanOrEqual(28_000_000n * 20n); // within 0.2%
    expect(lock.maturity).toBe(r.nextPaymentAt);
    // The rule moved on to the next month's payment.
    const after = (await h.get(`/v1/hedge-rules/${r.id}`, p.auth)).json();
    expect(Date.parse(after.nextPaymentAt)).toBeGreaterThan(Date.parse(r.nextPaymentAt));
    await h.del(`/v1/hedge-rules/${r.id}`, p.auth);
  });

  it("locks through acceptQuote's receipt fast path: active with confirmedAt at once", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 30 } });
    await toNextRun(r.id);
    const confirmedAt = new Date(h.clock.now().getTime() + 1_000);
    h.chain.confirmAt = confirmedAt;
    try {
      await pass();
    } finally {
      h.chain.confirmAt = null;
    }
    const [run] = await runsOf(r.id);
    expect(run).toMatchObject({ outcome: "ok", trigger: "schedule" });
    const lock = conforms("getLock", await h.get(`/v1/locks/${run!.lockId}`, p.auth));
    expect(lock).toMatchObject({ status: "active", confirmedAt: confirmedAt.toISOString() });
    await h.del(`/v1/hedge-rules/${r.id}`, p.auth);
  });

  it("caps a run at maxPerRunUsdc", async () => {
    const r = await rule({
      maxPerRunUsdc: "5000000",
      cadence: { type: "minutes", everyMinutes: 30 },
    });
    const run = (await h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth)).json();
    expect(run).toMatchObject({ outcome: "ok", usdcNotional: "5000000", capped: true });
    await h.del(`/v1/hedge-rules/${r.id}`, p.auth);
  });

  it("picks up a run a crash left behind without sending the lock twice", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 30 } });
    await toNextRun(r.id);
    const send = h.chain.send;
    // The chain takes the lock, then the database refuses what comes back (a NUL byte is not
    // valid text in Postgres): the lock's transaction rolls back after the send.
    h.chain.send = async (key, calls) => (await send(key, calls)).map((x) => `${x}\u0000` as Hex);
    const sendsBefore = h.sends.length;
    try {
      expect(await pass()).toMatchObject({ retrying: 1 });
    } finally {
      h.chain.send = send;
    }
    expect(h.sends.length).toBe(sendsBefore + 1);
    const [stalled] = await runsOf(r.id);
    expect(stalled).toMatchObject({ outcome: "running", errorCode: "INTERNAL", lockId: null });

    h.clock.advance(RESUME_AFTER_MS + 60_000);
    expect(await pass()).toMatchObject({ fired: 1 });
    const [done] = await runsOf(r.id);
    expect(done).toMatchObject({ id: stalled!.id, outcome: "ok", attempts: 2 });
    expect(h.sends.length).toBe(sendsBefore + 1);
    expect(await h.db.apiLock.count({ where: { quoteId: String(stalled!.quoteId) } })).toBe(1);
    await h.post(`/v1/hedge-rules/${r.id}`, { status: "paused" }, p.auth);
  });

  it("tries a chain refusal again with a fresh quote, then fails it", async () => {
    // Two hours' tenor, so the payment is still far enough off for each fresh quote.
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 60 }, tenorSeconds: 7_200 });
    await toNextRun(r.id);
    h.chain.failSends = true;
    try {
      expect(await pass()).toMatchObject({ retrying: 1 });
      h.clock.advance(RESUME_AFTER_MS + 60_000);
      expect(await pass()).toMatchObject({ retrying: 1 });
      h.clock.advance(RESUME_AFTER_MS + 60_000);
      expect(await pass()).toMatchObject({ failed: 1 });
    } finally {
      h.chain.failSends = false;
    }
    const [run] = await runsOf(r.id);
    expect(run).toMatchObject({ outcome: "failed", errorCode: "TRANSACTION_FAILED", attempts: 3 });
    const quotes = await h.db.quote.count({
      where: { organisationId: p.orgId, maturity: new Date(run!.paymentAt as string) },
    });
    expect(quotes).toBe(3);
    await h.post(`/v1/hedge-rules/${r.id}`, { status: "paused" }, p.auth);
  });

  it("records missed payments when the scheduler was down for over a period", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 2 } });
    await toNextRun(r.id);
    h.clock.advance(5 * 60_000);
    // Due: the payments at +0, +2 and +4 minutes. The newest is hedged, the others recorded.
    expect(await pass()).toMatchObject({ fired: 1, refused: 2 });
    const runs = await runsOf(r.id);
    expect(runs.map((x) => x.outcome)).toEqual(["ok", "refused", "refused"]);
    expect(Date.parse(String(runs[0]!.paymentAt)) - Date.parse(String(runs[2]!.paymentAt))).toBe(
      4 * 60_000,
    );
    expect(runs.slice(1).every((x) => x.errorCode === "MISSED")).toBe(true);
    await h.post(`/v1/hedge-rules/${r.id}`, { status: "paused" }, p.auth);
  });

  it("pauses, resumes from now, and archives", async () => {
    const r = await rule({ cadence: { type: "minutes", everyMinutes: 5 } });
    const paused = conforms(
      "updateHedgeRule",
      await h.post(`/v1/hedge-rules/${r.id}`, { status: "paused" }, p.auth),
    );
    expect(paused).toMatchObject({ status: "paused", nextRunAt: null, nextPaymentAt: null });
    h.clock.advance(Date.parse(r.nextRunAt) + 20 * 60_000 - h.clock.now().getTime());
    expect(await pass()).toMatchObject({ fired: 0 });
    const resumed = (
      await h.post(`/v1/hedge-rules/${r.id}`, { status: "active", hedgeBps: 5000 }, p.auth)
    ).json();
    expect(resumed).toMatchObject({ status: "active", hedgeBps: 5000 });
    expect(Date.parse(resumed.nextRunAt)).toBeGreaterThan(h.clock.now().getTime());
    expect(await pass()).toMatchObject({ fired: 0 });
    expect(await runsOf(r.id)).toEqual([]);

    const archived = conforms("archiveHedgeRule", await h.del(`/v1/hedge-rules/${r.id}`, p.auth));
    expect(archived.status).toBe("archived");
    const again = await h.post(`/v1/hedge-rules/${r.id}`, { status: "active" }, p.auth);
    expect(again.statusCode).toBe(409);
    const run = await h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth);
    expect(conforms("runHedgeRuleNext", run).code).toBe("WRONG_STATE");
    const list = conforms("listHedgeRules", await h.get("/v1/hedge-rules?status=archived", p.auth));
    expect(list.data.map((x: { id: string }) => x.id)).toContain(r.id);
  });

  it("refuses what a rule cannot do", async () => {
    const bad = async (body: Record<string, unknown>) => {
      const res = await h.post(
        "/v1/hedge-rules",
        {
          customerId: managedId,
          name: "Payroll",
          pair: "USDC/EURC",
          side: "sell_base",
          amount: "10000000",
          amountCurrency: "USDC",
          hedgeBps: 7000,
          cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
          tenorSeconds: 30 * 86_400,
          ...body,
        },
        p.auth,
      );
      return { status: res.statusCode, body: conforms("createHedgeRule", res) };
    };
    expect(await bad({ tenorSeconds: 3_600 })).toMatchObject({
      status: 400,
      body: { code: "TENOR_OUT_OF_RANGE", field: "tenorSeconds" },
    });
    expect(await bad({ hedgeBps: 10_001 })).toMatchObject({ status: 400 });
    expect(await bad({ amount: "0" })).toMatchObject({ status: 400 });
    expect(await bad({ cadence: { type: "weekly", dayOfWeek: 8, hourUtc: 9 } })).toMatchObject({
      status: 400,
    });
    expect(await bad({ customerId: plainId })).toMatchObject({
      status: 422,
      body: { field: "customerId" },
    });
    // A notify rule needs no managed wallet.
    expect(await bad({ customerId: plainId, execution: "notify" })).toMatchObject({ status: 201 });
    // Another organisation's rule reads as not found.
    const other = await h.partner();
    const mine = await rule();
    expect((await h.get(`/v1/hedge-rules/${mine.id}`, other.auth)).statusCode).toBe(404);
    await h.del(`/v1/hedge-rules/${mine.id}`, p.auth);
  });

  it("sends hedge_rule.due for a notify rule, with no quote or lock", async () => {
    const r = await rule({ customerId: plainId, execution: "notify" });
    const quotesBefore = await h.db.quote.count({ where: { organisationId: p.orgId } });
    const run = conforms(
      "runHedgeRuleNext",
      await h.post(`/v1/sandbox/hedge-rules/${r.id}/run-next`, {}, p.auth),
    );
    expect(run).toMatchObject({
      outcome: "ok",
      quoteId: null,
      lockId: null,
      targetAmount: "7000000",
    });
    expect(await h.db.quote.count({ where: { organisationId: p.orgId } })).toBe(quotesBefore);
    const due = await events("hedge_rule.due");
    expect(due.some((e) => (e.data as { id: string }).id === run.id)).toBe(true);
    await h.del(`/v1/hedge-rules/${r.id}`, p.auth);
  });
});

describe.skipIf(!url)("/v1 hedge rules outside the sandbox", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness({ env: "production" });
  });
  afterAll(() => h.close());

  it("refuses minute cadences, managed execution and run-next", async () => {
    const { auth } = await h.partner();
    const c = (
      await h.post("/v1/customers", { name: "Acme", country: "DE", wallets: [WALLET] }, auth)
    ).json();
    const body = {
      customerId: c.id,
      name: "Payroll",
      pair: "USDC/EURC",
      side: "sell_base",
      amount: "10000000",
      amountCurrency: "EURC",
      hedgeBps: 7000,
      cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
      tenorSeconds: 30 * 86_400,
    };
    for (const extra of [
      { cadence: { type: "minutes", everyMinutes: 1 }, execution: "notify" },
      { execution: "managed" },
    ]) {
      const res = await h.post("/v1/hedge-rules", { ...body, ...extra }, auth);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe("NOT_AVAILABLE_IN_MODE");
    }
    const ok = await h.post("/v1/hedge-rules", { ...body, execution: "notify" }, auth);
    expect(ok.statusCode).toBe(201);
    const run = await h.post(`/v1/sandbox/hedge-rules/${ok.json().id}/run-next`, {}, auth);
    expect(run.statusCode).toBe(422);
    expect(run.json().code).toBe("NOT_AVAILABLE_IN_MODE");
  });
});
