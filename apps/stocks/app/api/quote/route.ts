/**
 * POST /api/quote: a signed Stock Lock quote for the page's wallet.
 *
 * Refuses US visitors (Vercel geolocation) and anyone who has not confirmed they are not a
 * US person, then mirrors the stock's Base mainnet NAV, KYB-approves the wallet and signs
 * the quote (lib/quote-service). The wallet then sends createLock itself.
 */
import { NextResponse } from "next/server";
import { signQuote } from "../../../lib/quote-service";
import { parseQuoteRequest } from "../../../lib/request";
import { visitorCountry } from "../../../lib/server";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  if (visitorCountry(req.headers) === "US") {
    return fail(451, "Stock Locks is not available in the United States.");
  }
  const parsed = parseQuoteRequest(await req.json().catch(() => null));
  if (!parsed.ok) return fail(400, parsed.error);
  const result = await signQuote(parsed.value);
  return result.ok ? NextResponse.json(result.value) : fail(result.status, result.error);
}
