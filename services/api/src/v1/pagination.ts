/**
 * Cursor pagination: newest first, `limit` (1–100, default 20) and `startingAfter` (the id of
 * the last object on the previous page). Ordered by (createdAt, id) so ties never repeat or
 * skip a row.
 */
import { ApiError } from "./errors.js";

export interface PageQuery {
  limit?: number;
  startingAfter?: string;
}

export interface Page<T> {
  data: T[];
  hasMore: boolean;
  nextCursor: string | null;
}

type Row = { id: string; createdAt: Date };

/**
 * Prisma arguments for one page. `cursorRow` looks up the cursor's createdAt within the same
 * filter, so a cursor from another organisation is refused rather than leaking order.
 */
export async function pageArgs(
  q: PageQuery,
  cursorRow: (id: string) => Promise<Row | null>,
): Promise<{ where: object; orderBy: object[]; take: number }> {
  const limit = q.limit ?? 20;
  let where: object = {};
  if (q.startingAfter) {
    const c = await cursorRow(q.startingAfter);
    if (!c) {
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "startingAfter is not on this list.",
        "startingAfter",
      );
    }
    where = {
      OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }],
    };
  }
  return { where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1 };
}

/** Trim the extra row fetched to learn whether there is another page. */
export function page<T extends Row, U>(rows: T[], q: PageQuery, view: (r: T) => U): Page<U> {
  const limit = q.limit ?? 20;
  const hasMore = rows.length > limit;
  const kept = hasMore ? rows.slice(0, limit) : rows;
  return {
    data: kept.map(view),
    hasMore,
    nextCursor: hasMore ? kept[kept.length - 1]!.id : null,
  };
}
