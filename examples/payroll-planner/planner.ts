// Payroll planner: a company pays EUR salaries from USDC. For each pay date in payroll.csv, get
// a guaranteed rate and show the EURC it buys, the fee and the deposit. With --lock, lock them
// all (in the sandbox, with WeaveOS signing for a test wallet).
//
//   WEAVEOS_API_URL=… WEAVEOS_API_KEY=sk_test_… npm start [-- --lock]
//
// MIT licence. Amounts are exact: integer minor units (6 decimals) as bigint, never floats.
import { readFileSync } from "node:fs";
import { WeaveOS, WeaveOSError } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const lockThem = process.argv.includes("--lock");

/** "15.50" → 15_500_000n. Refuses more than 6 decimals rather than rounding money. */
function toMinor(usdc: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usdc.trim());
  if (!m) throw new Error(`Not a USDC amount: ${usdc}`);
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}
const show = (minor: bigint | string) => {
  const n = BigInt(minor);
  return `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, "0").slice(0, 2)}`;
};

interface Row {
  month: string;
  payDate: string;
  usdc: bigint;
}
const rows: Row[] = readFileSync(new URL("./payroll.csv", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [month, payDate, usdc] = line.split(",");
    return { month: month!, payDate: payDate!, usdc: toMinor(usdc!) };
  });

// The paying company, as a WeaveOS customer with a sandbox wallet and test funds.
const company = await weaveos.customers.create({
  name: "Example Payroll Ltd",
  country: "IE",
  managedWallet: true,
});
await weaveos.customers.startKyb(company.id, { company: "Example Payroll Ltd", country: "IE" });
await weaveos.customers.waitForKyb(company.id);
if (lockThem) {
  await weaveos.sandbox.faucet({ customerId: company.id }).catch((e: unknown) => {
    // Once per organisation per 24 hours. Each run makes a new company and wallet, so on a
    // second run this wallet stays empty and the locks below are refused: use a new key.
    if (!(e instanceof WeaveOSError && e.code === "RATE_LIMITED")) throw e;
    console.warn("Faucet already used by this organisation today: locks will lack funds.\n");
  });
}

let totalEurc = 0n;
let totalFee = 0n;
let totalDeposit = 0n;
console.log(
  [
    "Month".padEnd(11),
    "Pay date".padEnd(12),
    "USDC".padStart(9),
    "EURC guaranteed".padStart(19),
    "Fee+markup".padStart(10),
    "Deposit".padStart(9),
    "Lock",
  ].join("  "),
);
for (const r of rows) {
  try {
    const quote = await weaveos.quotes.create({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: r.usdc.toString(),
      maturity: new Date(`${r.payDate}T09:00:00Z`).toISOString(),
      customerId: company.id,
    });
    let lockNote = "-";
    if (lockThem) {
      const lock = await weaveos.locks.create({ quoteId: quote.id, execution: "managed" });
      const done = await weaveos.locks.waitFor(lock.id, ["active", "expired"]);
      lockNote = `${done.status} ${done.id.slice(0, 8)}`;
    }
    // WeaveOS's fee plus your partner markup: what the company pays on top of the deposit.
    const fee = BigInt(quote.fee) + BigInt(quote.partnerMarkup);
    totalEurc += BigInt(quote.receiveAmount);
    totalFee += fee;
    totalDeposit += BigInt(quote.deposit);
    console.log(
      [
        r.month.padEnd(11),
        r.payDate.padEnd(12),
        show(r.usdc).padStart(9),
        show(quote.receiveAmount).padStart(19),
        show(fee).padStart(10),
        show(quote.deposit).padStart(9),
        lockNote,
      ].join("  "),
    );
  } catch (e) {
    // A refusal is a plan result too: say why and keep going.
    const why = e instanceof WeaveOSError ? `${e.code}: ${e.message}` : String(e);
    console.log(`${r.month.padEnd(11)}  ${r.payDate.padEnd(12)}  refused (${why})`);
  }
}
console.log(
  `\nTotal: ${show(totalEurc)} EURC guaranteed, ${show(totalFee)} USDC in fees and markup, ` +
    `${show(totalDeposit)} USDC in deposits (returned at settlement).`,
);
if (!lockThem) console.log("Quotes only. Run with --lock to lock these rates.");
