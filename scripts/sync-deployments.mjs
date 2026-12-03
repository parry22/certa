// Copy contract addresses from contracts/deployments/<chainId>.json into
// packages/config/src/deployments.json, keyed by chain id. The local chain (31337)
// is skipped: a fork's addresses change with fork state, so they are never committed;
// the local config profile reads contracts/deployments/31337.json at load time instead.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const srcDir = join(root, "contracts/deployments");
const target = join(root, "packages/config/src/deployments.json");

const merged = JSON.parse(readFileSync(target, "utf8"));
const LOCAL_CHAIN_ID = "31337";
// <chainId>.json is the main deployment; <chainId>-sandbox.json the developer sandbox's.
for (const file of readdirSync(srcDir).filter((f) => /^\d+(-sandbox)?\.json$/.test(f))) {
  const key = file.replace(".json", "");
  if (key.split("-")[0] === LOCAL_CHAIN_ID) continue;
  merged[key] = { ...merged[key], ...JSON.parse(readFileSync(join(srcDir, file), "utf8")) };
}
writeFileSync(target, JSON.stringify(merged, null, 2) + "\n");
console.log(
  `Synced ${Object.keys(merged).length} chain(s) into packages/config/src/deployments.json`,
);
