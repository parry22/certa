/**
 * Metric 8: the TypeScript and Python SDK quickstarts (docs/samples/quickstart, the files the
 * docs include verbatim) run unchanged against a target API, each to a settled lock.
 *
 * Each quickstart takes the faucet once, and the faucet gives once per organisation a day, so
 * each needs its own sandbox organisation:
 *   CERTA_API_KEY_TS, CERTA_API_KEY_PY  sandbox keys (sk_test_…) of two organisations whose
 *                                       faucet has not been used in the last 24 hours; or
 *   SDK_QUICKSTART_SIGNUP=1             sign two up (POST /v1/sandbox/signup, 5 an hour per
 *                                       address) with SDK_QUICKSTART_EMAIL (default
 *                                       metrics@example.com, plus-addressed per language).
 * The keys are passed to the quickstart in its environment only, never printed.
 *
 *   CERTA_API_URL=https://… CERTA_API_KEY_TS=sk_test_… CERTA_API_KEY_PY=sk_test_… \
 *     pnpm --filter @certa/metrics sdks
 *
 * Python needs `uv` (the samples' quickstart:py runs it with Python 3.12). Each quickstart
 * takes the faucet's grant (5 USDC in the hosted sandbox), locks 3 USDC and gets about 2.75 EURC
 * back: Settlement needs that EURC as float (FundSandbox's fundFloat step).
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { opt, apiUrl, runId } from "./lib/env.js";
import { REPO_ROOT, Recorder } from "./lib/report.js";
import { log as logger } from "./lib/run.js";

const log = logger("sdks");
const RUN = runId();
const target = apiUrl();
const SAMPLES = join(REPO_ROOT, "docs/samples");

const langs = [
  {
    id: "sdk-quickstart-ts",
    name: "TypeScript SDK quickstart",
    script: "quickstart:ts",
    key: "CERTA_API_KEY_TS",
    tag: "ts",
  },
  {
    id: "sdk-quickstart-py",
    name: "Python SDK quickstart",
    script: "quickstart:py",
    key: "CERTA_API_KEY_PY",
    tag: "py",
  },
] as const;

async function signUp(tag: string): Promise<string> {
  const email = opt("SDK_QUICKSTART_EMAIL", "metrics@example.com").replace(
    "@",
    `+${tag}-${RUN.slice(0, 19).toLowerCase()}@`,
  );
  const res = await fetch(`${target}/v1/sandbox/signup`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ email, organisationName: `WeaveOS metrics ${tag}` }),
  });
  const body = (await res.json()) as {
    apiKey?: { secret?: string };
    code?: string;
    message?: string;
  };
  if (res.status !== 201 || !body.apiKey?.secret) {
    throw new Error(`sandbox sign-up: HTTP ${res.status} ${body.code ?? ""} ${body.message ?? ""}`);
  }
  return body.apiKey.secret;
}

/** Run one quickstart with the key in its environment; its output is kept (keys never are). */
function run(
  script: string,
  key: string,
): Promise<{ code: number | null; out: string; ms: number }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn("pnpm", ["--silent", "run", script], {
      cwd: SAMPLES,
      env: { ...process.env, WEAVEOS_API_URL: target, WEAVEOS_API_KEY: key },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const keep = (b: Buffer) => {
      const s = b.toString().split(key).join("sk_test_…");
      out += s;
      process.stdout.write(s);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGTERM"), 10 * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, ms: performance.now() - t0 });
    });
  });
}

for (const l of langs) {
  const rec = new Recorder(
    l.id,
    l.name,
    RUN,
    "runs unchanged against the target to a settled lock",
  );
  try {
    let key = opt(l.key);
    if (!key && opt("SDK_QUICKSTART_SIGNUP") === "1") {
      log(`${l.tag}: signing up a sandbox organisation`);
      key = await signUp(l.tag);
      rec.note("ran in a sandbox organisation signed up for this run");
    }
    if (!key) {
      rec.skip(
        `set ${l.key} (a sandbox key whose faucet is unused today) or SDK_QUICKSTART_SIGNUP=1`,
      );
      rec.save("");
      continue;
    }
    log(`${l.tag}: pnpm ${l.script} against ${target}`);
    const r = await run(l.script, key);
    const lines = r.out.trim().split("\n");
    const settled = lines.find((s) => /^Settled: lock\.settled for lock /.test(s));
    const rate = lines.find((s) => /^Rate /.test(s));
    rec.check(r.code === 0, `exited ${String(r.code)}: ${lines.slice(-3).join(" / ")}`);
    rec.check(!!settled, "did not print 'Settled: lock.settled …'");
    Object.assign(rec.figures, {
      "exit code": r.code,
      "took (s)": (r.ms / 1000).toFixed(1),
      quote: rate ?? null,
      settled: settled ?? null,
    });
    rec.save(
      settled
        ? `${settled} in ${(r.ms / 1000).toFixed(0)} s`
        : `failed after ${(r.ms / 1000).toFixed(0)} s`,
    );
  } catch (e) {
    rec.fail(e instanceof Error ? e.message : String(e));
    rec.save("Stopped by an error; see failures.");
  }
  if (rec.failures.length) process.exitCode = 1;
}
