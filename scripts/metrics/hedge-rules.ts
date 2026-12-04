/**
 * Owner metric "Auto-hedging": a rule ("hedge 70% of monthly euro payroll") fires on schedule
 * three times in a row (decision "Hedge rules (2026-12-04)").
 *
 * Against a sandbox API (local or hosted) it: sets up a customer with a managed sandbox wallet,
 * waits for its checks, takes the faucet's test USDC, creates a rule that hedges 70% of a EURC
 * payment due every minute (sandbox cadence), then waits for the keeper to fire it on schedule.
 * It passes when the first scheduled runs are N `ok` runs in a row (N = 3), on consecutive
 * payment slots, each with its own lock for 70% of the payment, maturing on the payment date,
 * and active on-chain. It then archives the rule.
 *
 * It records one metric result, `hedge-rules`, like the other scripts of @certa/metrics
 * (run-all runs it as `hedge-rules`): FAIL lists every problem found.
 *
 * Settings come from the environment only (never the command line, so a key stays out of the
 * shell history and the process list):
 *   CERTA_API_URL               the API (default the hosted sandbox; local: http://127.0.0.1:4000)
 *   CERTA_API_KEY               an sk_test_ key with the lock scope (unset: SKIP)
 *   HEDGE_PROOF_CUSTOMER_ID     optional: reuse this customer (managed wallet, checks approved)
 *   HEDGE_PROOF_AMOUNT_MINOR    the payment, EURC minor units (default 4000000: 4 EURC)
 *   HEDGE_PROOF_BPS             the share (default 7000: 70%)
 *   HEDGE_PROOF_EVERY_MINUTES   the cadence (default 1)
 *   HEDGE_PROOF_RUNS            how many in a row (default 3)
 *   HEDGE_PROOF_TENOR_S         lock this long before each payment (default 3930: the
 *                               shortest the API takes with the default config)
 *   HEDGE_PROOF_TIMEOUT_S       give up after this long (default: 4 minutes plus the runs)
 *
 * Local stack: scripts/metrics/hedge-rules-local.sh. Hosted sandbox: set CERTA_API_KEY and run
 * `pnpm --filter @certa/metrics hedge-rules`.
 */
import { randomUUID } from "node:crypto";
import { SetupError, apiKey, apiUrl, runId } from "./lib/env.js";
import { Recorder } from "./lib/report.js";
import { guard } from "./lib/run.js";

const env = process.env;
const API = apiUrl();
const rec = new Recorder(
  "hedge-rules",
  "Auto-hedging (hedge rules)",
  runId(),
  "a rule hedging 70% of a recurring EURC payment fires on schedule 3 times in a row",
);
const int = (name: string, fallback: number) => {
  const raw = env[name]?.trim();
  const n = raw ? Number(raw) : fallback;
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
};
const AMOUNT = BigInt(int("HEDGE_PROOF_AMOUNT_MINOR", 4_000_000));
const BPS = int("HEDGE_PROOF_BPS", 7000);
const EVERY = int("HEDGE_PROOF_EVERY_MINUTES", 1);
const RUNS = int("HEDGE_PROOF_RUNS", 3);
const TENOR = int("HEDGE_PROOF_TENOR_S", 3930);
const TIMEOUT_MS = int("HEDGE_PROOF_TIMEOUT_S", 240 + RUNS * EVERY * 60) * 1000;
/** The EURC leg of each lock must land this close to the hedged share (sized at the forward). */
const TOLERANCE_BPS = 50n;

interface Run {
  id: string;
  paymentAt: string;
  trigger: "schedule" | "sandbox";
  outcome: "running" | "ok" | "refused" | "failed";
  targetAmount: string;
  usdcNotional: string | null;
  lockId: string | null;
  errorCode: string | null;
  reason: string | null;
}
interface Lock {
  id: string;
  status: string;
  maturity: string;
  usdcNotional: string;
  receiveAmount: string;
  reference: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey()}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(method === "POST" || method === "DELETE" ? { "idempotency-key": randomUUID() } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (res.status === 429 && attempt < 5) {
      await sleep(Number(res.headers.get("retry-after") ?? 2) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }
}

async function until<T>(what: string, fn: () => Promise<T | null>, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== null) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(2000);
  }
}

/** A customer with a managed sandbox wallet, checks approved, and test USDC for deposits. */
async function customer(): Promise<string> {
  if (env.HEDGE_PROOF_CUSTOMER_ID) return env.HEDGE_PROOF_CUSTOMER_ID;
  const c = await api<{ id: string }>("POST", "/v1/customers", {
    name: "Hedge rule proof GmbH",
    country: "DE",
    wallets: [],
    managedWallet: true,
  });
  await api("POST", `/v1/customers/${c.id}/kyb`, {
    company: "Hedge rule proof GmbH",
    country: "DE",
  });
  log(`customer ${c.id}: waiting for its checks`);
  await until(
    "KYB approval",
    async () => {
      const s = await api<{ kybStatus: string }>("GET", `/v1/customers/${c.id}`);
      if (s.kybStatus === "rejected") throw new Error("KYB rejected");
      return s.kybStatus === "approved" ? true : null;
    },
    180_000,
  );
  const grant = await api<{ usdc: string }>("POST", "/v1/sandbox/faucet", { customerId: c.id });
  log(`faucet: ${grant.usdc} USDC (minor units) to the managed wallet`);
  // The grant lands on-chain a moment later; the first run is a minute or more away.
  return c.id;
}

async function main() {
  if (!apiKey().startsWith("sk_test_")) {
    throw new SetupError("CERTA_API_KEY must be a sandbox key (sk_test_…).");
  }
  log(`API ${API}`);
  const customerId = await customer();
  const target = (AMOUNT * BigInt(BPS)) / 10_000n;
  const rule = await api<{ id: string; nextPaymentAt: string; nextRunAt: string }>(
    "POST",
    "/v1/hedge-rules",
    {
      customerId,
      name: "Proof payroll",
      pair: "USDC/EURC",
      side: "sell_base",
      amount: AMOUNT.toString(),
      amountCurrency: "EURC",
      hedgeBps: BPS,
      cadence: { type: "minutes", everyMinutes: EVERY },
      tenorSeconds: TENOR,
      execution: "managed",
    },
  );
  log(`rule ${rule.id}: ${BPS / 100}% of ${AMOUNT} EURC every ${EVERY} min`);
  log(`first payment ${rule.nextPaymentAt}, first run due ${rule.nextRunAt}`);

  let runs: Run[];
  try {
    runs = await until(
      `${RUNS} finished scheduled runs`,
      async () => {
        const page = await api<{ data: Run[] }>(
          "GET",
          `/v1/hedge-rules/${rule.id}/runs?limit=${RUNS + 10}`,
        );
        const scheduled = page.data.filter((r) => r.trigger === "schedule").reverse();
        const done = scheduled.filter((r) => r.outcome !== "running");
        // Stop at the first run that did not lock: the streak is already broken.
        const broken = done.find((r) => r.outcome !== "ok");
        if (broken) return scheduled;
        return done.length >= RUNS && scheduled.slice(0, RUNS).every((r) => r.outcome === "ok")
          ? scheduled
          : null;
      },
      TIMEOUT_MS,
    );
  } finally {
    // Do not keep locking after the proof, whatever happened.
    await api("DELETE", `/v1/hedge-rules/${rule.id}`).catch((e) => log(`archive failed: ${e}`));
  }

  const first = runs.slice(0, RUNS);
  for (const r of first) {
    log(
      `run ${r.paymentAt}: ${r.outcome}${r.errorCode ? ` ${r.errorCode}` : ""}` +
        `${r.reason ? ` (${r.reason})` : ""} target ${r.targetAmount} EURC, ` +
        `notional ${r.usdcNotional ?? "-"} USDC, lock ${r.lockId ?? "-"}`,
    );
  }
  const problems: string[] = [];
  if (first.length < RUNS) problems.push(`only ${first.length} scheduled runs`);
  first.forEach((r, i) => {
    if (r.outcome !== "ok") problems.push(`run ${i + 1} is ${r.outcome} ${r.errorCode ?? ""}`);
    if (BigInt(r.targetAmount) !== target) {
      problems.push(`run ${i + 1} hedged ${r.targetAmount}, expected ${target}`);
    }
    if (i > 0) {
      const gap = Date.parse(r.paymentAt) - Date.parse(first[i - 1]!.paymentAt);
      if (gap !== EVERY * 60_000) problems.push(`runs ${i} and ${i + 1} are ${gap / 1000} s apart`);
    }
  });
  const lockIds = first.map((r) => r.lockId).filter((x): x is string => Boolean(x));
  if (new Set(lockIds).size !== RUNS) problems.push(`${new Set(lockIds).size} distinct locks`);

  // Each lock: on-chain (active), maturing on its payment date, 70% of the payment in EURC.
  const locks: Lock[] = [];
  for (const r of first) {
    if (!r.lockId) continue;
    const lock = await until(
      `lock ${r.lockId} on-chain`,
      async () => {
        const l = await api<Lock>("GET", `/v1/locks/${r.lockId}`);
        return l.status === "pending" ? null : l;
      },
      120_000,
    ).catch((e: Error) => {
      problems.push(e.message);
      return null;
    });
    if (!lock) continue;
    locks.push(lock);
    if (lock.status !== "active") problems.push(`lock ${lock.id} is ${lock.status}`);
    if (Date.parse(lock.maturity) !== Date.parse(r.paymentAt)) {
      problems.push(`lock ${lock.id} matures ${lock.maturity}, not ${r.paymentAt}`);
    }
    const off = BigInt(lock.receiveAmount) - target;
    if ((off < 0n ? -off : off) * 10_000n > target * TOLERANCE_BPS) {
      problems.push(`lock ${lock.id} receives ${lock.receiveAmount} EURC, target ${target}`);
    }
    if (lock.usdcNotional !== r.usdcNotional) {
      problems.push(`lock ${lock.id} notional ${lock.usdcNotional}, run ${r.usdcNotional}`);
    }
  }

  const result = {
    metric: "auto-hedging",
    pass: problems.length === 0,
    ruleId: rule.id,
    runsInARow: first.filter((r) => r.outcome === "ok").length,
    targetEurcMinor: target.toString(),
    locks: locks.map((l) => ({
      id: l.id,
      status: l.status,
      maturity: l.maturity,
      usdcNotional: l.usdcNotional,
      receiveEurc: l.receiveAmount,
      reference: l.reference,
    })),
    problems,
  };
  console.log(JSON.stringify(result, null, 2));
  for (const p of problems) rec.fail(p);
  Object.assign(rec.figures, {
    rule: rule.id,
    "runs in a row": result.runsInARow,
    "target EURC (minor)": result.targetEurcMinor,
    ...Object.fromEntries(
      locks.map((l, i) => [
        `lock ${i + 1}`,
        `${l.id}: ${l.status}, matures ${l.maturity}, ${l.usdcNotional} USDC for ${l.receiveAmount} EURC`,
      ]),
    ),
  });
  rec.save(
    `${result.runsInARow} of ${RUNS} scheduled runs in a row locked ${BPS / 100}% of the payment`,
  );
  if (result.pass) {
    log(`PASS: ${RUNS} scheduled runs in a row, each locked ${BPS / 100}% of the payment`);
  }
}

await guard([rec], main);
