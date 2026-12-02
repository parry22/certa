/* global fetch, console */
// Refresh the committed EUR/USD snapshot from the ECB's public data API.
// The landing page uses these reference rates for its indicative calculator and its
// 12-month swing chart. Usage: node apps/web/scripts/fetch-ecb.mjs
import { writeFileSync } from "node:fs";
import path from "node:path";

const end = new Date();
const start = new Date(end);
start.setUTCFullYear(end.getUTCFullYear() - 1);
const day = (d) => d.toISOString().slice(0, 10);
const url =
  "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A" +
  `?startPeriod=${day(start)}&endPeriod=${day(end)}&format=csvdata`;

const res = await fetch(url);
if (!res.ok) throw new Error(`ECB API answered ${res.status}`);
const [header, ...rows] = (await res.text()).trim().split("\n");
const cols = header.split(",");
const iDate = cols.indexOf("TIME_PERIOD");
const iValue = cols.indexOf("OBS_VALUE");
const observations = rows
  .map((r) => r.split(","))
  .filter((c) => c[iValue])
  .map((c) => ({ date: c[iDate], usdPerEur: c[iValue] }));

const out = {
  source: "ECB euro foreign exchange reference rates (US dollar/Euro, 2.15 pm CET)",
  sourceUrl: "https://data.ecb.europa.eu/data/datasets/EXR/EXR.D.USD.EUR.SP00.A",
  fetchedAt: new Date().toISOString(),
  observations,
};
const file = path.join(import.meta.dirname, "../data/eurusd-ecb.json");
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(`Wrote ${observations.length} observations to ${file}`);
