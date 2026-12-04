/**
 * POST /api/agent/quote: the same signed quote as /api/quote, for agents, paid per call
 * with x402 ($0.001 Circle USDC on Base Sepolia). The MCP server (apps/stocks/mcp) calls it
 * with @x402/fetch. Same rules: no US visitors, no US persons.
 */
import { withX402 } from "@x402/next";
import { NextResponse, type NextRequest } from "next/server";
import { signQuote } from "../../../../lib/quote-service";
import { parseQuoteRequest } from "../../../../lib/request";
import { visitorCountry } from "../../../../lib/server";
import { agentQuoteRoute, payTo, resourceServer } from "../../../../lib/x402";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

async function handler(req: NextRequest): Promise<NextResponse> {
  if (visitorCountry(req.headers) === "US") {
    return fail(451, "Stock Locks is not available in the United States.");
  }
  const parsed = parseQuoteRequest(await req.json().catch(() => null));
  if (!parsed.ok) return fail(400, parsed.error);
  const result = await signQuote(parsed.value);
  return result.ok ? NextResponse.json(result.value) : fail(result.status, result.error);
}

let wrapped: ((req: NextRequest) => Promise<NextResponse>) | undefined;

export async function POST(req: NextRequest): Promise<NextResponse> {
  const to = payTo();
  if (!to) return fail(503, "Agent quotes are not configured.");
  wrapped ??= withX402(handler, { "/api/agent/quote": agentQuoteRoute(to) }, resourceServer());
  return wrapped(req);
}
