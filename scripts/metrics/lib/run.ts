/**
 * How every metric script runs: its recorders are saved whatever happens. A missing setting
 * (SetupError) skips them with the reason; any other error fails the ones not yet saved.
 */
import { SetupError } from "./env.js";
import type { Recorder } from "./report.js";

export async function guard(
  recorders: Recorder[],
  body: (saved: Set<string>) => Promise<void>,
): Promise<void> {
  const saved = new Set<string>();
  try {
    await body(saved);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    for (const r of recorders) {
      if (saved.has(r.id)) continue;
      if (e instanceof SetupError) r.skip(message);
      else r.fail(`stopped: ${message}`);
      r.save(e instanceof SetupError ? "" : "Stopped by an error; see failures.");
      saved.add(r.id);
    }
    if (!(e instanceof SetupError)) {
      console.error(e);
      process.exitCode = 1;
    }
  }
  if (recorders.some((r) => r.failures.length > 0)) process.exitCode = 1;
}

export const log = (tag: string) => (msg: string) =>
  console.log(`[${new Date().toISOString().slice(11, 19)} ${tag}] ${msg}`);
