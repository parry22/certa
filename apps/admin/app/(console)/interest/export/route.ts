import { NextResponse, type NextRequest } from "next/server";
import { listSiteInterest, MAX_INTEREST_LIMIT } from "../../../../lib/admin-api";
import { TOKEN_COOKIE } from "../../../../lib/cookies";
import { interestCsvHeader, interestCsvRow } from "../../../../lib/csv";
import { isInterestKind } from "../../../../lib/types";

const BOM = String.fromCharCode(0xfeff);

/** Stop after this many pages (1,000,000 rows) in case a cursor never ends. */
const MAX_PAGES = 5_000;

/**
 * Every sign-up (optionally of one kind) as CSV, streamed page by page from the admin API.
 * The first page is read before answering, so a refused token or a down API turns into a
 * redirect with a message instead of a broken file. A later failure aborts the download, so
 * a partial file is never mistaken for a complete one.
 */
export async function GET(request: NextRequest) {
  const token = request.cookies.get(TOKEN_COOKIE)?.value;
  if (!token) return NextResponse.redirect(new URL("/sign-in?next=/interest", request.url), 303);

  const raw = request.nextUrl.searchParams.get("kind");
  const kind = isInterestKind(raw) ? raw : null;

  const first = await listSiteInterest(token, { kind, limit: MAX_INTEREST_LIMIT });
  if (!first.ok) {
    if (first.error.reason === "unauthorized") {
      return NextResponse.redirect(new URL("/sign-out?reason=expired", request.url), 303);
    }
    const back = new URL("/interest", request.url);
    if (kind) back.searchParams.set("kind", kind);
    back.searchParams.set("exportError", first.error.reason);
    return NextResponse.redirect(back, 303);
  }

  const encoder = new TextEncoder();
  let cursor = first.data.nextCursor;
  let pages = 1;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // The BOM makes Excel read the file as UTF-8.
      const head = `${BOM}${interestCsvHeader()}${first.data.data.map(interestCsvRow).join("")}`;
      controller.enqueue(encoder.encode(head));
    },
    async pull(controller) {
      if (cursor === null) {
        controller.close();
        return;
      }
      if (pages >= MAX_PAGES) {
        controller.error(new Error(`CSV export stopped after ${MAX_PAGES} pages`));
        return;
      }
      const page = await listSiteInterest(token, { kind, limit: MAX_INTEREST_LIMIT, cursor });
      if (!page.ok) {
        controller.error(new Error(`CSV export failed: ${page.error.message}`));
        return;
      }
      if (page.data.nextCursor !== null && page.data.nextCursor === cursor) {
        controller.error(new Error("CSV export stopped: the API returned the same cursor twice"));
        return;
      }
      pages += 1;
      controller.enqueue(encoder.encode(page.data.data.map(interestCsvRow).join("")));
      cursor = page.data.nextCursor;
    },
  });

  const date = new Date().toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="site-interest-${kind ?? "all"}-${date}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
