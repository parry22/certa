/**
 * Postgres versions of the engine's stores. Each takes a Prisma client or a transaction
 * client, so a caller can group writes (and tests can roll everything back).
 *
 * Money columns are Decimal(78,0) and cross this boundary as bigint, never as a float.
 */
import type { Prisma, PrismaClient } from "@certa/db";
import type { Pair } from "@certa/types";
import type { LockSide, LockSource, LockStatus, LockView } from "./exposure.js";
import type { LockMirror } from "./reconcile.js";
import type {
  FundingRecord,
  HedgeStore,
  LedgerRecord,
  LedgerStore,
  LedgerType,
  MarginTransferRecord,
  OrderRecord,
  PositionSnapshot,
  ReconciliationRecord,
  ReconciliationStore,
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

export class PrismaReconciliationStore implements ReconciliationStore {
  constructor(private readonly db: Db) {}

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
