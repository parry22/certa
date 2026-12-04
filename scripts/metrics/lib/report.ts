/**
 * Results of the metric scripts: each writes one JSON file per metric into the results folder
 * (METRICS_OUT_DIR, default docs/metrics/results), and run-all turns them into
 * docs/metrics/report.md and report.json.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { opt } from "./env.js";

export type Status = "PASS" | "FAIL" | "SKIP";

export interface TxRef {
  label: string;
  hash: string;
  url: string;
}

export interface MetricResult {
  /** Stable id, also the file name: lifecycle, convert-pay, cancel, default, … */
  id: string;
  /** The owner's metric, in words. */
  name: string;
  status: Status;
  /** One line: what was measured against what target. */
  summary: string;
  runId: string;
  target: string;
  startedAt: string;
  durationMs: number;
  /** Figures for the report (counts, timings, amounts as strings). */
  figures: Record<string, string | number | boolean | null>;
  /** Every failure, with its reason. */
  failures: string[];
  /** Why it was skipped, or notes worth reading. */
  notes: string[];
  txs: TxRef[];
}

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "../../..");
export const outDir = () =>
  resolve(opt("METRICS_OUT_DIR") ?? join(REPO_ROOT, "docs/metrics/results"));

/** Collects one metric's result while a script runs. */
export class Recorder {
  readonly started = Date.now();
  readonly failures: string[] = [];
  readonly notes: string[] = [];
  readonly txs: TxRef[] = [];
  readonly figures: MetricResult["figures"] = {};
  private skipped: string | null = null;

  constructor(
    readonly id: string,
    readonly name: string,
    readonly runId: string,
    readonly target: string,
    private readonly explorerTx: (hash: string) => string = (h) => h,
  ) {}

  fail(reason: string) {
    this.failures.push(reason);
    console.log(`  FAIL ${this.id}: ${reason}`);
  }
  note(text: string) {
    this.notes.push(text);
    console.log(`  note ${this.id}: ${text}`);
  }
  check(ok: boolean, reason: string) {
    if (!ok) this.fail(reason);
    return ok;
  }
  tx(label: string, hash: string | null | undefined) {
    if (hash) this.txs.push({ label, hash, url: this.explorerTx(hash) });
  }
  skip(reason: string) {
    this.skipped = reason;
    console.log(`  SKIP ${this.id}: ${reason}`);
  }

  result(summary: string): MetricResult {
    const status: Status = this.skipped ? "SKIP" : this.failures.length ? "FAIL" : "PASS";
    return {
      id: this.id,
      name: this.name,
      status,
      summary: this.skipped ? `Skipped: ${this.skipped}` : summary,
      runId: this.runId,
      target: this.target,
      startedAt: new Date(this.started).toISOString(),
      durationMs: Date.now() - this.started,
      figures: this.figures,
      failures: this.failures,
      notes: this.skipped ? [this.skipped, ...this.notes] : this.notes,
      txs: this.txs,
    };
  }

  /** Write the result file and print one line. */
  save(summary: string): MetricResult {
    const r = this.result(summary);
    writeResult(r);
    console.log(`${r.status} ${r.id}: ${r.summary}`);
    return r;
  }
}

export function writeResult(r: MetricResult) {
  const dir = outDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${r.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
}

export function readResults(runId?: string): MetricResult[] {
  let files: string[];
  try {
    files = readdirSync(outDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((f) => JSON.parse(readFileSync(join(outDir(), f), "utf8")) as MetricResult)
    .filter((r) => !runId || r.runId === runId);
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The report: a table of every metric, then each metric's figures, failures, notes and links. */
export function renderReport(
  results: MetricResult[],
  meta: { runId: string; apiUrl: string; explorer: string; startedAt: string; order: string[] },
): string {
  const ordered = [...results].sort(
    (a, b) =>
      (meta.order.indexOf(a.id) + 1 || 99) - (meta.order.indexOf(b.id) + 1 || 99) ||
      a.id.localeCompare(b.id),
  );
  const count = (s: Status) => ordered.filter((r) => r.status === s).length;
  const lines = [
    "# Testnet success metrics: report",
    "",
    `Run \`${meta.runId}\`, started ${meta.startedAt}, against \`${meta.apiUrl}\` (explorer: ${meta.explorer}).`,
    "Written by `scripts/metrics/run-all.ts`; see `docs/metrics/README.md` for how to run it.",
    "",
    `**${count("PASS")} passed, ${count("FAIL")} failed, ${count("SKIP")} skipped.**`,
    "",
    "| Metric | Result | Measured | Took |",
    "| --- | --- | --- | --- |",
    ...ordered.map(
      (r) =>
        `| ${cell(r.name)} | **${r.status}** | ${cell(r.summary)} | ${seconds(r.durationMs)} |`,
    ),
    "",
  ];
  for (const r of ordered) {
    lines.push(`## ${r.name} (\`${r.id}\`): ${r.status}`, "", r.summary, "");
    lines.push(`Target: ${r.target}`, "");
    const figs = Object.entries(r.figures);
    if (figs.length) {
      lines.push("| Figure | Value |", "| --- | --- |");
      for (const [k, v] of figs) lines.push(`| ${cell(k)} | ${cell(String(v))} |`);
      lines.push("");
    }
    if (r.failures.length) {
      lines.push("Failures:", "", ...r.failures.map((f) => `- ${f}`), "");
    }
    if (r.notes.length) lines.push("Notes:", "", ...r.notes.map((n) => `- ${n}`), "");
    if (r.txs.length) {
      const shown = r.txs.slice(0, 30);
      lines.push("Transactions:", "", ...shown.map((t) => `- ${t.label}: [${t.hash}](${t.url})`));
      if (r.txs.length > shown.length) {
        lines.push(`- … and ${r.txs.length - shown.length} more in \`results/${r.id}.json\``);
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
