// An invoicing app in one file: an invoice page where the customer locks the EUR amount they
// will receive for a USDC payment, and a webhook that marks the invoice paid on lock.settled.
//
//   WEAVEOS_API_URL=… WEAVEOS_API_KEY=sk_test_… WEAVEOS_WEBHOOK_SECRET=whsec_… npm start
//   open http://localhost:5050
//
// MIT licence. Uses Node's http module only, so every WeaveOS call is easy to see.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { WeaveOS, WeaveOSError, constructEvent } from "@weaveos/sdk";

const PORT = Number(process.env.PORT ?? 5050);
const ORIGIN = process.env.APP_ORIGIN ?? `http://localhost:${PORT}`;
const DOCS = process.env.CERTA_DOCS_URL;
const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const widgetJs = readFileSync(
  createRequire(import.meta.url).resolve("@weaveos/widget/script"),
  "utf8",
);

// A stand-in for your database: one customer and one invoice.
interface Invoice {
  id: string;
  customerId: string;
  usdc: string; // minor units
  dueInSeconds: number;
  lockId?: string;
  status: "open" | "locked" | "paid";
}
const invoices = new Map<string, Invoice>();

async function setup() {
  const customer = await weaveos.customers.create({
    name: "Acme GmbH",
    country: "DE",
    managedWallet: true, // sandbox only: WeaveOS signs for this test customer
  });
  await weaveos.customers.startKyb(customer.id, { company: "Acme GmbH", country: "DE" });
  await weaveos.customers.waitForKyb(customer.id);
  await weaveos.sandbox.faucet({ customerId: customer.id }).catch((e: unknown) => {
    // Once per organisation a day. This new customer's wallet stays empty, so locking will
    // fail: use a fresh sandbox key, or come back tomorrow.
    if (!(e instanceof WeaveOSError && e.code === "RATE_LIMITED")) throw e;
    console.warn(`Faucet: ${e.message} Locks from this run will fail for lack of test USDC.`);
  });
  invoices.set("INV-1001", {
    id: "INV-1001",
    customerId: customer.id,
    usdc: "10000000",
    dueInSeconds: 7 * 86_400,
    status: "open",
  });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function invoicePage(inv: Invoice): Promise<string> {
  // The browser gets a 15-minute customer token, never the API key.
  const { token } = await weaveos.customerTokens.create({
    customerId: inv.customerId,
    origin: ORIGIN,
  });
  const button =
    inv.status === "open"
      ? `<weaveos-lock-button api-url="${esc(weaveos.baseUrl)}" token="${esc(token)}"
           customer-id="${esc(inv.customerId)}" amount="${inv.usdc}" tenor="${inv.dueInSeconds}"
           theme="light" counterparty="WeaveOS"${DOCS ? ` terms-url="${esc(DOCS)}/sandbox-terms"` : ""}></weaveos-lock-button>`
      : `<p>Rate locked (lock ${esc(inv.lockId ?? "")}). Status: <strong>${inv.status}</strong>.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Invoice ${inv.id}</title>
<style>body{font:16px system-ui,sans-serif;max-width:480px;margin:40px auto;padding:0 16px}</style>
</head><body><main>
<h1>Invoice ${inv.id}</h1>
<p>Amount due: ${(Number(inv.usdc) / 1e6).toFixed(2)} USDC, payable in EUR in ${inv.dueInSeconds / 86_400} days.</p>
${button}
</main>
<script src="/weaveos-widget.js"></script>
<script>
  document.querySelector("weaveos-lock-button")?.addEventListener("weaveos-locked", async (e) => {
    await fetch("/invoices/${inv.id}/lock", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ lockId: e.detail.lockId }) });
    location.reload();
  });
</script></body></html>`;
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  if (req.method === "GET" && url.pathname === "/weaveos-widget.js") {
    res.writeHead(200, { "content-type": "text/javascript" }).end(widgetJs);
    return;
  }
  if (req.method === "GET" && url.pathname === "/") {
    const html = await invoicePage(invoices.get("INV-1001")!);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    return;
  }
  const lockRoute = /^\/invoices\/([\w-]+)\/lock$/.exec(url.pathname);
  if (req.method === "POST" && lockRoute) {
    const inv = invoices.get(lockRoute[1]!);
    const { lockId } = JSON.parse(await body(req)) as { lockId: string };
    // Trust the API, not the browser: the lock must exist and belong to this customer.
    const lock = await weaveos.locks.get(lockId);
    if (!inv || lock.customerId !== inv.customerId) {
      res.writeHead(400).end();
      return;
    }
    Object.assign(inv, { lockId, status: "locked" });
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/webhooks/weaveos") {
    const raw = await body(req);
    let event;
    try {
      event = await constructEvent(
        raw,
        req.headers["weaveos-signature"] as string,
        process.env.WEAVEOS_WEBHOOK_SECRET!,
      );
    } catch {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200).end();
    if (event.type === "lock.settled") {
      const lockId = (event.data as { id?: string }).id;
      for (const inv of invoices.values()) if (inv.lockId === lockId) inv.status = "paid";
    }
    return;
  }
  res.writeHead(404).end();
}

await setup();
createServer((req, res) => {
  handle(req, res).catch((e: unknown) => {
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end();
  });
}).listen(PORT, () => console.log(`Invoice page: ${ORIGIN}`));
