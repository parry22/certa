/* global console, process */
// The script-tag build: one minified file that defines <weaveos-lock-button>, and the size budget
// (decision X10: under 30 KB, aiming for 15 KB, gzipped).
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const out = "dist/weaveos-widget.js";
await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  outfile: out,
  legalComments: "none",
});
const gz = gzipSync(readFileSync(out)).length;
const kb = (gz / 1024).toFixed(1);
if (gz > 30 * 1024) {
  console.error(`${out}: ${kb} KB gzipped, over the 30 KB budget`);
  process.exit(1);
}
console.log(`${out}: ${kb} KB gzipped (budget 30 KB)`);
