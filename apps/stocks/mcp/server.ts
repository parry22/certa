/**
 * Certa Stock Locks as an MCP server (stdio): quote, lock, settle and positions over the
 * @certa/stock-locks SDK, plus the demo's time travel. Quotes are bought per call with x402.
 *
 *   claude mcp add certa-stocks -- npx tsx apps/stocks/mcp/server.ts
 *
 * Settings: see mcp/agent.ts. Put AGENT_PRIVATE_KEY in apps/stocks/.env.agent (git-ignored),
 * never on the command line. Testnet only: the server knows Base Sepolia and a local anvil.
 * stdout carries the protocol, so everything else goes to stderr.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { formatUnits, STOCKS } from "@certa/stock-locks";
import * as z from "zod/v4";
import { Agent, AgentError, describePosition, loadEnvFile, readConfig } from "./agent";

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const json = (value: unknown): ToolResult => ({
  content: [
    {
      type: "text",
      text: JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2),
    },
  ],
});

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return json(await fn());
  } catch (err) {
    const message =
      err instanceof AgentError
        ? err.message
        : err instanceof Error
          ? ((err as Error & { shortMessage?: string }).shortMessage ?? err.message)
          : String(err);
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

const symbols = STOCKS.map((s) => s.symbol) as [string, ...string[]];
const lockId = z.string().regex(/^[1-9]\d{0,19}$/, "a lock id, like 12");

export function createServer(agent: Agent): McpServer {
  const server = new McpServer(
    { name: "certa-stock-locks", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Certa Stock Locks: cash-settled price locks on US stocks, on Base Sepolia (testnet, " +
        "test USDC). Not available in the United States or to US persons: confirm that with " +
        "your user before quoting. A lock is a contract on a price, with no shareholder rights. " +
        "Flow: quote, then lock with the quoteId (quotes last two minutes), then settle after " +
        "maturity. On the demo, time_travel moves a lock's maturity to now.",
    },
  );

  server.registerTool(
    "quote",
    {
      title: "Quote a Stock Lock",
      description:
        "A signed quote for the agent's address, priced from the stock's Chainlink B20 NAV on " +
        "Base mainnet. Paid per call with x402 (USDC on Base Sepolia). Products: forward (one " +
        "price on a date), earnings (across an earnings release; date is the release day), " +
        "collar (zero-cost band; protection is the distance of the protected strike from the " +
        "forward, 0.02-0.3). Long locks a buying price, short a selling price.",
      inputSchema: z.object({
        notUsPerson: z
          .literal(true)
          .describe("Your user confirmed they are not a US person and not in the United States."),
        symbol: z.enum(symbols),
        product: z.enum(["forward", "earnings", "collar"]),
        direction: z.enum(["long", "short"]),
        shares: z.string().describe('Shares of the stock, like "10" or "2.5".'),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe("Maturity (or earnings release) date, YYYY-MM-DD, a NYSE trading day."),
        timing: z
          .enum(["before-open", "after-close"])
          .optional()
          .describe("Earnings locks: when the release comes out."),
        protection: z.number().min(0.02).max(0.3).optional(),
      }),
    },
    ({ notUsPerson: _, ...input }) =>
      run(async () => {
        const q = await agent.quote(input);
        return {
          quoteId: q.quoteId,
          expiresAt: new Date(Number(q.quote.expiry) * 1000).toISOString(),
          payUpfrontUsdc: formatUnits(
            BigInt(q.quote.deposit) + BigInt(q.quote.fee) + BigInt(q.quote.partnerMarkup),
            6,
            2,
          ),
          terms: q.terms,
        };
      }),
  );

  server.registerTool(
    "lock",
    {
      title: "Lock a quoted price",
      description:
        "Approve the deposit and fee in test USDC and create the lock from a quoteId. The lock " +
        "is an ERC-721 minted to the agent. Returns the lockId.",
      inputSchema: z.object({ quoteId: z.string().regex(/^\d{1,80}$/) }),
    },
    ({ quoteId }) => run(() => agent.lock(quoteId)),
  );

  server.registerTool(
    "settle",
    {
      title: "Settle a matured lock",
      description:
        "Settle a lock the agent holds, at the first NAV published at or after maturity. A gain " +
        "is paid in USDC with the deposit back; a loss comes out of the deposit first.",
      inputSchema: z.object({ lockId }),
    },
    ({ lockId: id }) =>
      run(async () => {
        const r = await agent.settle(BigInt(id));
        return { hashes: r.hashes, position: r.position ? describePosition(r.position) : null };
      }),
  );

  server.registerTool(
    "positions",
    {
      title: "List Stock Locks",
      description: "Locks held by an address (default: the agent), newest first.",
      inputSchema: z.object({ owner: z.string().optional() }),
      annotations: { readOnlyHint: true },
    },
    ({ owner }) => run(async () => (await agent.positions(owner)).map(describePosition)),
  );

  server.registerTool(
    "faucet",
    {
      title: "Get test USDC",
      description: "Mint the demo's test USDC (tUSDC) to the agent, for deposits and fees.",
      inputSchema: z.object({}),
    },
    () => run(() => agent.faucet()),
  );

  server.registerTool(
    "time_travel",
    {
      title: "Demo: bring a lock's maturity to now",
      description:
        "Base Sepolia demo only. Moves an active lock's maturity to now and republishes the " +
        "latest mainnet NAV, so the lock can be settled straight away.",
      inputSchema: z.object({ lockId }),
    },
    ({ lockId: id }) => run(() => agent.timeTravel(BigInt(id))),
  );

  return server;
}

function main() {
  loadEnvFile(process.env.AGENT_ENV_FILE);
  const agent = new Agent(readConfig(process.env));
  const c = agent.config;
  console.error(
    `certa-stock-locks: ${c.chain.name}, site ${c.siteUrl}, ` +
      `${c.paidQuotes ? "x402-paid" : "free"} quotes, agent ${agent.address ?? "(read-only)"}` +
      (c.deployment ? "" : `; ${c.deploymentError}`),
  );
  serveStdio(() => createServer(agent));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
