/**
 * Load test for POST /v1/quotes (Phase 4 acceptance: 50 quotes a second, p95 under 500 ms).
 *
 *   CERTA_API_KEY=sk_test_… pnpm --filter @certa/api load:quotes
 *
 * Open loop: requests start on a fixed schedule whatever the responses take, so slow answers
 * show up as latency instead of lowering the rate. Each customer may ask for 30 quotes a
 * minute (the per-customer cap), so the quotes are spread over enough customers, made and
 * KYB-approved first. Exits non-zero if p95 is 500 ms or more or any quote was refused.
 *
 *   CERTA_API_URL   default http://127.0.0.1:4000
 *   RATE            quotes a second, default 50
 *   DURATION        seconds, default 30
 *   CUSTOMERS       default: enough for the cap, plus a fifth
 */
import { randomBytes, randomUUID } from "node:crypto";

const API = process.env.CERTA_API_URL ?? "http://127.0.0.1:4000";
const KEY = process.env.CERTA_API_KEY;
if (!KEY) throw new Error("Set CERTA_API_KEY (local: pnpm --filter @certa/api dev:key).");
const RATE = Number(process.env.RATE ?? 50);
const DURATION = Number(process.env.DURATION ?? 30);
const CAP_PER_MINUTE = 30;
const total = RATE * DURATION;
const perCustomer = Math.max(1, Math.floor((CAP_PER_MINUTE * Math.min(DURATION, 60)) / 60));
const CUSTOMERS = Number(process.env.CUSTOMERS ?? Math.ceil((total / perCustomer) * 1.2));

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${KEY}`,
      ...(body !== undefined
        ? { "content-type": "application/json", "idempotency-key": randomUUID() }
        : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function customers(n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = await api("POST", "/v1/customers", {
      name: `Load ${i}`,
      country: "DE",
      wallets: [`0x${randomBytes(20).toString("hex")}`],
    });
    if (c.status !== 201) throw new Error(`customer: ${c.status} ${JSON.stringify(c.body)}`);
    const id = c.body.id as string;
    const k = await api("POST", `/v1/customers/${id}/kyb`, { company: `Load ${i}`, country: "DE" });
    if (k.status !== 200) throw new Error(`kyb: ${k.status} ${JSON.stringify(k.body)}`);
    ids.push(id);
  }
  // The keeper approves them on LockManager, then here.
  const deadline = Date.now() + 10 * 60_000;
  for (const id of ids) {
    for (;;) {
      const c = await api("GET", `/v1/customers/${id}`);
      if (c.body.kybStatus === "approved") break;
      if (Date.now() > deadline) throw new Error(`customer ${id} is still ${c.body.kybStatus}`);
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }
  return ids;
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

console.log(`Making ${CUSTOMERS} customers and waiting for their KYB…`);
const ids = await customers(CUSTOMERS);
console.log(`${total} quotes at ${RATE}/s over ${DURATION}s, across ${ids.length} customers`);

const latencies: number[] = [];
const statuses = new Map<number, number>();
const examples = new Map<number, unknown>();
const start = performance.now();
const inFlight: Promise<void>[] = [];
for (let i = 0; i < total; i++) {
  const due = start + (i * 1000) / RATE;
  const wait = due - performance.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  inFlight.push(
    (async () => {
      const t = performance.now();
      const r = await api("POST", "/v1/quotes", {
        pair: "USDC/EURC",
        side: i % 2 === 0 ? "sell_base" : "buy_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * 86_400,
        customerId: ids[i % ids.length],
      }).catch((e: unknown) => ({ status: 0, body: { error: String(e) } }));
      latencies.push(performance.now() - t);
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
      if (!examples.has(r.status)) examples.set(r.status, r.body);
    })(),
  );
}
await Promise.all(inFlight);
const elapsed = (performance.now() - start) / 1000;

const sorted = [...latencies].sort((a, b) => a - b);
const p50 = percentile(sorted, 50);
const p95 = percentile(sorted, 95);
const p99 = percentile(sorted, 99);
console.log(
  JSON.stringify(
    {
      quotes: total,
      achievedPerSecond: Number((total / elapsed).toFixed(1)),
      statuses: Object.fromEntries(statuses),
      latencyMs: {
        p50: Math.round(p50),
        p95: Math.round(p95),
        p99: Math.round(p99),
        max: Math.round(sorted.at(-1)!),
      },
    },
    null,
    2,
  ),
);
for (const [status, body] of examples) {
  if (status !== 201) console.log(`example ${status}:`, JSON.stringify(body));
}
const refused = total - (statuses.get(201) ?? 0);
if (p95 >= 500 || refused > 0) {
  console.error(`FAILED: p95 ${Math.round(p95)} ms, ${refused} quotes not given`);
  process.exit(1);
}
console.log(`PASSED: p95 ${Math.round(p95)} ms under 500 ms, every quote given`);
