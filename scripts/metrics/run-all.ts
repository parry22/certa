/**
 * Runs every metric script against one target, one after another (they share a wallet and the
 * per-customer quote cap), then writes docs/metrics/report.md and report.json: PASS / FAIL /
 * SKIP per metric, figures and timings, failures with reasons, transaction links.
 *
 *   CERTA_API_URL=https://… CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… \
 *     pnpm --filter @certa/metrics all
 *
 * METRICS_ONLY=limits,speed   run only these scripts (names below)
 * METRICS_SKIP=soak,sdks      run all but these
 * METRICS_RUN_ID              names the run (default: the start time)
 * METRICS_REPORT_DIR          where report.md and report.json go (default docs/metrics)
 *
 * Every other setting is the scripts' own (see docs/metrics/README.md). A script whose settings
 * are missing records SKIP with the reason; the run goes on.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apiUrl, opt } from "./lib/env.js";
import { sandboxConfig } from "./lib/chain.js";
import { REPO_ROOT, outDir, readResults, renderReport } from "./lib/report.js";
import { log as logger } from "./lib/run.js";

const log = logger("all");
const here = dirname(fileURLToPath(import.meta.url));

/** In this order: the cheap reads first, the long soak last but one. */
export const SCRIPTS = [
  { name: "limits", file: "safety-limits.ts", ids: ["limit-per-lock", "limit-utilisation"] },
  { name: "pool", file: "pool-notice.ts", ids: ["pool-live", "pool-withdrawal"] },
  { name: "speed", file: "speed.ts", ids: ["quote-latency", "lock-speed"] },
  { name: "convert-pay", file: "convert-pay.ts", ids: ["convert-pay"] },
  { name: "cancel-default", file: "cancel-default.ts", ids: ["cancel", "default"] },
  { name: "kill-switch", file: "kill-switch.ts", ids: ["kill-switch"] },
  { name: "window-locks", file: "window-locks.ts", ids: ["window-locks"] },
  { name: "hedge-rules", file: "hedge-rules.ts", ids: ["hedge-rules"] },
  { name: "soak", file: "soak-locks.ts", ids: ["lifecycle", "lock-confirmation", "webhooks"] },
  { name: "sdks", file: "sdk-quickstarts.ts", ids: ["sdk-quickstart-ts", "sdk-quickstart-py"] },
] as const;

export function selected(only: string | undefined, skip: string | undefined) {
  const list = (s: string | undefined) =>
    (s ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const o = list(only);
  const k = list(skip);
  const unknown = [...o, ...k].filter((n) => !SCRIPTS.some((s) => s.name === n));
  if (unknown.length) {
    throw new Error(
      `Unknown script(s): ${unknown.join(", ")}. Known: ${SCRIPTS.map((s) => s.name).join(", ")}`,
    );
  }
  return SCRIPTS.filter((s) => (o.length === 0 || o.includes(s.name)) && !k.includes(s.name));
}

function runScript(file: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(here, file)], {
      cwd: here,
      env,
      stdio: "inherit",
    });
    child.on("close", done);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runId = opt("METRICS_RUN_ID") ?? new Date().toISOString().replace(/[:.]/g, "-");
  const startedAt = new Date().toISOString();
  const env = { ...process.env, METRICS_RUN_ID: runId, METRICS_OUT_DIR: outDir() };
  const scripts = selected(opt("METRICS_ONLY"), opt("METRICS_SKIP"));
  log(`run ${runId} against ${apiUrl()}: ${scripts.map((s) => s.name).join(", ")}`);
  const exits: Record<string, number | null> = {};
  for (const s of scripts) {
    log(`---- ${s.name}`);
    exits[s.name] = await runScript(s.file, env);
    log(`---- ${s.name} exited ${String(exits[s.name])}`);
  }

  const results = readResults(runId);
  // A script that died before saving anything is a failure in the report too.
  for (const s of scripts) {
    for (const id of s.ids) {
      if (results.some((r) => r.id === id)) continue;
      results.push({
        id,
        name: id,
        status: "FAIL",
        summary: `${s.file} exited ${String(exits[s.name])} without a result`,
        runId,
        target: "",
        startedAt,
        durationMs: 0,
        figures: {},
        failures: [`${s.file} wrote no result for ${id}`],
        notes: [],
        txs: [],
      });
    }
  }
  let explorer = "";
  try {
    explorer = opt("METRICS_EXPLORER_URL") ?? sandboxConfig().chain.explorerUrl ?? "";
  } catch {
    // No config: the links in the results are already absolute.
  }
  const order = SCRIPTS.flatMap((s) => [...s.ids]);
  const md = renderReport(results, { runId, apiUrl: apiUrl(), explorer, startedAt, order });
  const dir = resolve(opt("METRICS_REPORT_DIR") ?? join(REPO_ROOT, "docs/metrics"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.md"), md);
  writeFileSync(
    join(dir, "report.json"),
    `${JSON.stringify({ runId, apiUrl: apiUrl(), explorer, startedAt, finishedAt: new Date().toISOString(), results }, null, 2)}\n`,
  );
  const failed = results.filter((r) => r.status === "FAIL").length;
  log(`wrote ${join(dir, "report.md")}: ${results.length - failed} not failed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
