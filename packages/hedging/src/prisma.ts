/**
 * Postgres versions of the engine's stores. Each takes a Prisma client or a transaction
 * client, so a caller can group writes (and tests can roll everything back).
 *
 * Money columns are Decimal(78,0) and cross this boundary as bigint, never as a float.
 */
import type { Prisma, PrismaClient } from "@certa/db";
import type { Pair } from "@certa/types";
import type { LockSide, LockSource, LockStatus, LockView } from "./exposure.js";
import type { VenueTotals } from "./pnl.js";
import type { LockMirror } from "./reconcile.js";
import type {
  FundingRecord,
  HedgeStore,
  LedgerRecord,
  LedgerStore,
  LedgerType,
  MarginTransferRecord,
  Mismatch,
  OrderRecord,
  PnlBasis,
  PnlDayClose,
  PnlDayRecord,
  PnlDayStart,
  PnlDayStore,
  PositionSnapshot,
  ReconciliationRecord,
  ReconciliationReviews,
  ReconciliationStore,
  ReviewInput,
  ReviewResult,
  ReviewedRun,
  RiskEventRecord,
  RiskEventStore,
  Severity,
} from "./stores.js";

export type Db = PrismaClient | Prisma.TransactionClient;

const big = (d: { toFixed(): string }) => BigInt(d.toFixed());
const bigOrNull = (d: { toFixed(): string } | null) => (d === null ? null : big(d));
const str = (b: bigint | null) => (b === null ? null : b.toString());

export class PrismaHedgeStore implements HedgeStore {
  constructor(private readonly db: Db) {}

  async saveOrder(o: OrderRecord) {
    await this.db.hedgeOrder.create({
      data: {
        id: o.id,
        venue: o.venue,
        venueOrderId: o.venueOrderId,
        pair: o.pair,
        side: o.side,
        size: o.size.toString(),
        limitRate: str(o.limitRate),
        filled: o.filled.toString(),
        avgRate: str(o.avgRate),
        fee: o.fee.toString(),
        status: o.status,
        reason: o.reason,
        createdAt: o.at,
      },
    });
    if (o.filled > 0n) {
      await this.db.hedgeFill.create({
        data: {
          orderId: o.id,
          venue: o.venue,
          pair: o.pair,
          side: o.side,
          size: o.filled.toString(),
          rate: (o.avgRate ?? 0n).toString(),
          fee: o.fee.toString(),
          createdAt: o.at,
        },
      });
    }
  }

  async recordedPosition(venue: string, pair: Pair) {
    const rows = await this.db.$queryRaw<Array<{ pos: string }>>`
      SELECT COALESCE(SUM(CASE WHEN side = 'buy' THEN size ELSE -size END), 0)::text AS pos
      FROM hedge_fill WHERE venue = ${venue} AND pair = ${pair}`;
    return BigInt(rows[0]?.pos ?? "0");
  }

  async savePosition(p: PositionSnapshot) {
    await this.db.hedgePosition.create({
      data: {
        venue: p.venue,
        pair: p.pair,
        sizeMinor: p.sizeMinor.toString(),
        entryRate: str(p.entryRate),
        margin: p.margin.toString(),
        equity: p.equity.toString(),
        fundingPaid: p.fundingPaid.toString(),
        takenAt: p.takenAt,
      },
    });
  }

  async lastPosition(venue: string, pair: Pair): Promise<PositionSnapshot | null> {
    const r = await this.db.hedgePosition.findFirst({
      where: { venue, pair },
      orderBy: { takenAt: "desc" },
    });
    if (!r) return null;
    return {
      venue: r.venue,
      pair: r.pair as Pair,
      sizeMinor: big(r.sizeMinor),
      entryRate: bigOrNull(r.entryRate),
      margin: big(r.margin),
      equity: big(r.equity),
      fundingPaid: big(r.fundingPaid),
      takenAt: r.takenAt,
    };
  }

  async saveMarginTransfer(t: MarginTransferRecord) {
    await this.db.marginTransfer.create({
      data: {
        venue: t.venue,
        direction: t.direction,
        amount: t.amount.toString(),
        status: t.status,
        error: t.error,
        createdAt: t.at,
      },
    });
  }

  async saveFunding(f: FundingRecord[]) {
    for (const x of f) {
      const seen = await this.db.fundingPayment.findFirst({
        where: { venue: x.venue, pair: x.pair, paidAt: x.paidAt },
        select: { id: true },
      });
      if (seen) continue;
      await this.db.fundingPayment.create({
        data: { venue: x.venue, pair: x.pair, amount: x.amount.toString(), paidAt: x.paidAt },
      });
    }
  }
}

export class PrismaRiskEventStore implements RiskEventStore {
  constructor(private readonly db: Db) {}

  #view(r: {
    id: string;
    rule: string;
    subject: string;
    severity: string;
    value: string;
    threshold: string;
    action: string;
    status: string;
    openedAt: Date;
    resolvedAt: Date | null;
    details: unknown;
  }): RiskEventRecord {
    return {
      id: r.id,
      rule: r.rule,
      subject: r.subject,
      severity: r.severity as Severity,
      value: r.value,
      threshold: r.threshold,
      action: r.action,
      status: r.status as "open" | "resolved",
      openedAt: r.openedAt,
      resolvedAt: r.resolvedAt,
      ...(r.details ? { details: r.details as Record<string, unknown> } : {}),
    };
  }

  async open(e: Omit<RiskEventRecord, "id" | "status" | "resolvedAt">) {
    const r = await this.db.riskEvent.create({
      data: {
        rule: e.rule,
        subject: e.subject,
        severity: e.severity,
        value: e.value,
        threshold: e.threshold,
        action: e.action,
        status: "open",
        openedAt: e.openedAt,
        ...(e.details ? { details: e.details as Prisma.InputJsonValue } : {}),
      },
    });
    return this.#view(r);
  }

  async resolve(id: string, at: Date) {
    await this.db.riskEvent.updateMany({
      where: { id, status: "open" },
      data: { status: "resolved", resolvedAt: at },
    });
  }

  async openEvents() {
    const rows = await this.db.riskEvent.findMany({
      where: { status: "open" },
      orderBy: { openedAt: "asc" },
    });
    return rows.map((r) => this.#view(r));
  }
}

const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

export class PrismaLedgerStore implements LedgerStore {
  constructor(private readonly db: Db) {}

  async post(entries: LedgerRecord[]) {
    if (entries.length === 0) return;
    await this.db.ledgerEntry.createMany({
      data: entries.map((e) => ({
        day: dayDate(e.day),
        lockKey: e.lockKey,
        type: e.type,
        amount: e.amount.toString(),
      })),
      skipDuplicates: true,
    });
  }

  async entries(filter: { day?: string; lockKey?: string } = {}) {
    const rows = await this.db.ledgerEntry.findMany({
      where: {
        ...(filter.day ? { day: dayDate(filter.day) } : {}),
        ...(filter.lockKey ? { lockKey: filter.lockKey } : {}),
      },
      orderBy: [{ day: "asc" }, { lockKey: "asc" }, { type: "asc" }],
    });
    return rows.map((r) => ({
      day: r.day.toISOString().slice(0, 10),
      lockKey: r.lockKey,
      type: r.type as LedgerType,
      amount: big(r.amount),
    }));
  }
}

type RunRow = {
  id: string;
  startedAt: Date;
  finishedAt: Date;
  ok: boolean;
  checked: Prisma.JsonValue;
  mismatches: Prisma.JsonValue;
  riskEventId: string | null;
  reviewedBy: string | null;
  reviewReason: string | null;
  reviewedAt: Date | null;
};

const runOf = (r: RunRow): ReviewedRun => ({
  id: r.id,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  ok: r.ok,
  checked: r.checked as unknown as ReconciliationRecord["checked"],
  mismatches: r.mismatches as unknown as Mismatch[],
  riskEventId: r.riskEventId,
  reviewedBy: r.reviewedBy,
  reviewReason: r.reviewReason,
  reviewedAt: r.reviewedAt,
});

export class PrismaReconciliationStore implements ReconciliationStore, ReconciliationReviews {
  constructor(private readonly db: Db) {}

  async lastStartedAt() {
    const row = await this.db.reconciliationRun.findFirst({
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    });
    return row?.startedAt ?? null;
  }

  async unreviewed() {
    const rows = await this.db.reconciliationRun.findMany({
      where: { ok: false, reviewedAt: null },
      orderBy: { startedAt: "asc" },
    });
    return rows.map(runOf);
  }

  /** In one transaction: the run, its risk event and an audit_log row (or nothing). */
  async review(id: string, input: ReviewInput): Promise<ReviewResult> {
    const work = async (tx: Prisma.TransactionClient): Promise<ReviewResult> => {
      // Lock the row so two reviewers cannot both succeed.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM reconciliation_run WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return { status: "not_found" };
      const before = await tx.reconciliationRun.findUniqueOrThrow({ where: { id } });
      if (before.ok) return { status: "nothing_to_review" };
      if (before.reviewedAt !== null) return { status: "already_reviewed", run: runOf(before) };
      const after = await tx.reconciliationRun.update({
        where: { id },
        data: { reviewedBy: input.actor, reviewReason: input.reason, reviewedAt: input.at },
      });
      if (before.riskEventId !== null) {
        await tx.riskEvent.updateMany({
          where: { id: before.riskEventId, status: "open" },
          data: { status: "resolved", resolvedAt: input.at },
        });
      }
      await tx.auditLog.create({
        data: {
          actor: input.actor,
          action: "reconciliation.review",
          target: `reconciliation_run:${id}`,
          before: { reviewedAt: null, riskEventId: before.riskEventId, riskEvent: "open" },
          after: {
            reviewedAt: input.at.toISOString(),
            reviewedBy: input.actor,
            riskEvent: before.riskEventId === null ? null : "resolved",
          },
          reason: input.reason,
        },
      });
      return { status: "reviewed", run: runOf(after) };
    };
    // Inside a caller's transaction (a TransactionClient has no $transaction) run in it.
    return "$transaction" in this.db
      ? (this.db as PrismaClient).$transaction(work)
      : work(this.db as Prisma.TransactionClient);
  }

  async save(r: ReconciliationRecord) {
    await this.db.reconciliationRun.create({
      data: {
        id: r.id,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        ok: r.ok,
        checked: r.checked,
        mismatches: r.mismatches as unknown as Prisma.InputJsonValue,
        riskEventId: r.riskEventId,
      },
    });
  }
}

type LockRow = {
  chainId: number;
  onchainId: { toFixed(): string };
  pair: string;
  side: string;
  status: string;
  usdcNotional: { toFixed(): string };
  deliverAmount: { toFixed(): string };
  receiveAmount: { toFixed(): string };
  fee: { toFixed(): string };
  reserve: { toFixed(): string };
  deposit: { toFixed(): string };
  rate: { toFixed(): string };
  customer: string;
  receiver: string;
  openedAt: Date;
  maturity: Date;
  closedAt: Date | null;
};

export function lockViewOf(r: LockRow): LockView {
  const side = r.side as LockSide;
  return {
    key: `${r.chainId}:${r.onchainId.toFixed()}`,
    pair: r.pair as Pair,
    side,
    status: r.status as LockStatus,
    usdcNotional: big(r.usdcNotional),
    eurcAmount: side === "sell_base" ? big(r.receiveAmount) : big(r.deliverAmount),
    fee: big(r.fee),
    reserve: big(r.reserve),
    deposit: big(r.deposit),
    rate: big(r.rate),
    customer: r.customer,
    receiver: r.receiver,
    openedAt: r.openedAt,
    maturity: r.maturity,
    closedAt: r.closedAt,
  };
}

/** The indexer's lock mirror, as the hedger, P&L and reconciliation read it. */
export class PrismaLockSource implements LockSource, LockMirror {
  constructor(
    private readonly db: Db,
    private readonly chainId: number,
  ) {}

  async active(pair?: Pair) {
    const rows = await this.db.lock.findMany({
      where: { chainId: this.chainId, status: "active", ...(pair ? { pair } : {}) },
    });
    return rows.map(lockViewOf);
  }

  async all() {
    return (await this.db.lock.findMany({ where: { chainId: this.chainId } })).map(lockViewOf);
  }

  async openDuring(from: Date, to: Date) {
    const rows = await this.db.lock.findMany({
      where: {
        chainId: this.chainId,
        openedAt: { lt: to },
        OR: [{ closedAt: null }, { closedAt: { gt: from } }],
      },
    });
    return rows.map(lockViewOf);
  }
}

type PnlDayRow = {
  day: Date;
  basis: string;
  startMarks: Prisma.JsonValue;
  startVenueTrading: { toFixed(): string };
  startVenueFees: { toFixed(): string };
  startVenueFunding: { toFixed(): string };
  recordedAt: Date;
  closeAt: Date | null;
  closeMarks: Prisma.JsonValue;
  closeVenueTrading: { toFixed(): string } | null;
  closeVenueFees: { toFixed(): string } | null;
  closeVenueFunding: { toFixed(): string } | null;
  closeFees: { toFixed(): string } | null;
  closeFeeLocks: Prisma.JsonValue;
};

const marksJson = (m: ReadonlyMap<string, bigint | null>) =>
  Object.fromEntries([...m].map(([k, v]) => [k, v === null ? null : v.toString()]));
const marksOf = (j: Prisma.JsonValue) =>
  new Map(
    Object.entries(j as Record<string, string | null>).map(([k, v]) => [
      k,
      v === null ? null : BigInt(v),
    ]),
  );

function pnlDayOf(r: PnlDayRow): PnlDayRecord {
  const closeVenues: VenueTotals | null =
    r.closeVenueTrading && r.closeVenueFees && r.closeVenueFunding
      ? {
          trading: big(r.closeVenueTrading),
          fees: big(r.closeVenueFees),
          funding: big(r.closeVenueFunding),
        }
      : null;
  const close: PnlDayClose | null =
    r.closeAt && closeVenues && r.closeFees && r.closeMarks
      ? {
          at: r.closeAt,
          marks: marksOf(r.closeMarks) as Map<string, bigint>,
          venues: closeVenues,
          feesToday: big(r.closeFees),
          feeLocks: (r.closeFeeLocks ?? []) as string[],
        }
      : null;
  return {
    day: r.day.toISOString().slice(0, 10),
    basis: r.basis as PnlBasis,
    recordedAt: r.recordedAt,
    startMarks: marksOf(r.startMarks),
    startVenues: {
      trading: big(r.startVenueTrading),
      fees: big(r.startVenueFees),
      funding: big(r.startVenueFunding),
    },
    close,
  };
}

/**
 * The P&L day baseline in Postgres. The unique (chain, day) key means one start per day: a
 * second process's insert is skipped and it adopts the stored start. certa_app may update only
 * the close columns.
 */
export class PrismaPnlDayStore implements PnlDayStore {
  constructor(
    private readonly db: Db,
    private readonly chainId: number,
  ) {}

  async start(s: PnlDayStart) {
    let sum = 0n;
    for (const m of s.startMarks.values()) sum += m ?? 0n;
    const { count } = await this.db.pnlDay.createMany({
      data: [
        {
          chainId: this.chainId,
          day: dayDate(s.day),
          basis: s.basis,
          startLocksValue: sum.toString(),
          startMarks: marksJson(s.startMarks),
          startVenueTrading: s.startVenues.trading.toString(),
          startVenueFees: s.startVenues.fees.toString(),
          startVenueFunding: s.startVenues.funding.toString(),
          recordedAt: s.recordedAt,
        },
      ],
      skipDuplicates: true,
    });
    const row = await this.db.pnlDay.findUniqueOrThrow({
      where: { chainId_day: { chainId: this.chainId, day: dayDate(s.day) } },
    });
    return { day: pnlDayOf(row), created: count === 1 };
  }

  async latest(day: string) {
    const row = await this.db.pnlDay.findFirst({
      where: { chainId: this.chainId, day: { lte: dayDate(day) } },
      orderBy: { day: "desc" },
    });
    return row ? pnlDayOf(row) : null;
  }

  async checkpoint(day: string, c: PnlDayClose) {
    await this.db.pnlDay.updateMany({
      where: { chainId: this.chainId, day: dayDate(day) },
      data: {
        closeAt: c.at,
        closeMarks: marksJson(c.marks),
        closeVenueTrading: c.venues.trading.toString(),
        closeVenueFees: c.venues.fees.toString(),
        closeVenueFunding: c.venues.funding.toString(),
        closeFees: c.feesToday.toString(),
        closeFeeLocks: c.feeLocks,
      },
    });
  }
}
