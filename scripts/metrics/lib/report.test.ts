import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Recorder, readResults, renderReport, type MetricResult } from "./report.js";
import { SCRIPTS, selected } from "../run-all.js";

const result = (over: Partial<MetricResult>): MetricResult => ({
  id: "x",
  name: "X",
  status: "PASS",
  summary: "fine",
  runId: "r1",
  target: "t",
  startedAt: "2026-12-04T00:00:00.000Z",
  durationMs: 1_500,
  figures: {},
  failures: [],
  notes: [],
  txs: [],
  ...over,
});

describe("recorder", () => {
  const prev = process.env.METRICS_OUT_DIR;
  afterEach(() => {
    if (prev === undefined) delete process.env.METRICS_OUT_DIR;
    else process.env.METRICS_OUT_DIR = prev;
  });

  it("is PASS without failures, FAIL with one, SKIP when skipped; files are read back by run", () => {
    process.env.METRICS_OUT_DIR = mkdtempSync(join(tmpdir(), "metrics-"));
    const ok = new Recorder("a", "A", "run-1", "t", (h) => `https://x/tx/${h}`);
    ok.tx("create", "0xabc");
    ok.tx("none", null);
    expect(ok.save("good").status).toBe("PASS");
    const bad = new Recorder("b", "B", "run-1", "t");
    bad.check(false, "broken");
    expect(bad.save("bad")).toMatchObject({ status: "FAIL", failures: ["broken"] });
    const skipped = new Recorder("c", "C", "run-2", "t");
    skipped.skip("no key");
    expect(skipped.save("")).toMatchObject({ status: "SKIP", summary: "Skipped: no key" });

    const run1 = readResults("run-1");
    expect(run1.map((r) => r.id).sort()).toEqual(["a", "b"]);
    expect(run1.find((r) => r.id === "a")!.txs).toEqual([
      { label: "create", hash: "0xabc", url: "https://x/tx/0xabc" },
    ]);
  });
});

describe("report", () => {
  it("lists every metric in order with its result, then the details and links", () => {
    const md = renderReport(
      [
        result({ id: "b", name: "Second", status: "FAIL", failures: ["it | broke"] }),
        result({
          id: "a",
          name: "First",
          figures: { "p95 (ms)": 412 },
          txs: [{ label: "settle", hash: "0x1", url: "https://e/tx/0x1" }],
        }),
      ],
      {
        runId: "r1",
        apiUrl: "https://api",
        explorer: "https://e",
        startedAt: "s",
        order: ["a", "b"],
      },
    );
    expect(md).toContain("**1 passed, 1 failed, 0 skipped.**");
    expect(md.indexOf("| First | **PASS**")).toBeLessThan(md.indexOf("| Second | **FAIL**"));
    expect(md).toContain("| p95 (ms) | 412 |");
    expect(md).toContain("- settle: [0x1](https://e/tx/0x1)");
    expect(md).toContain("- it | broke");
    expect(md).toContain("| 1.5 s |");
  });
});

describe("run-all selection", () => {
  it("runs everything by default, or only / all but the named scripts", () => {
    expect(selected(undefined, undefined)).toHaveLength(SCRIPTS.length);
    expect(selected("limits, speed", undefined).map((s) => s.name)).toEqual(["limits", "speed"]);
    expect(selected(undefined, "soak,sdks").map((s) => s.name)).not.toContain("soak");
    expect(() => selected("nope", undefined)).toThrow(/Unknown script/);
  });

  it("runs the window-lock and hedge-rule proofs by their own names", () => {
    expect(selected("window-locks,hedge-rules", undefined)).toEqual([
      { name: "window-locks", file: "window-locks.ts", ids: ["window-locks"] },
      { name: "hedge-rules", file: "hedge-rules.ts", ids: ["hedge-rules"] },
    ]);
  });

  it("names a result id for every script once", () => {
    const ids = SCRIPTS.flatMap((s) => [...s.ids]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
