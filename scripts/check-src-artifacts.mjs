// Fail if compiled output (.js, .js.map, .d.ts, .d.ts.map) is tracked inside a
// workspace src/ directory. tsc writes to dist/; a stray emit into src/ shadows the
// TypeScript source (e.g. `import "./index.js"` resolves to stale JS in Vitest).
// Run by the root `lint` turbo task; see .gitignore for the matching ignore rules.
import { execFileSync } from "node:child_process";

const ARTIFACT =
  /^(?:packages|services|apps)\/[^/]+\/src\/(?:.+\/)?[^/]+\.(?:js|js\.map|d\.ts|d\.ts\.map)$/;

let files;
try {
  files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
} catch {
  console.log("check-src-artifacts: not a git checkout, skipping");
  process.exit(0);
}

const offenders = files.filter((f) => ARTIFACT.test(f));
if (offenders.length > 0) {
  console.error("Compiled files are tracked inside src/ directories:");
  for (const f of offenders) console.error(`  ${f}`);
  console.error("Remove them with `git rm --cached <file>` (build output belongs in dist/).");
  process.exit(1);
}
console.log("check-src-artifacts: no compiled files tracked under src/");
