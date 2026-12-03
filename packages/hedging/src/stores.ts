/**
 * Where the engine records what it does. Each store has an in-memory version for tests and
 * the simulation; services use the Prisma versions in prisma.ts.
 */
import type { Pair } from "@certa/types";
import type { VenueSide } from "@certa/adapters";

export interface OrderRecord {
  id: string;
  venue: string;
  venueOrderId: string | null;
  pair: Pair;
  side: VenueSide;
  size: bigint;
  limitRate: bigint | null;
  filled: bigint;
  avgRate: bigint | null;
  fee: bigint;
  status: "placed" | "filled" | "cancelled" | "failed";
  reason: Record<string, string>;
  at: Date;
}

export interface PositionSnapshot {
  venue: string;
  pair: Pair;
  sizeMinor: bigint;
  entryRate: bigint | null;
  margin: bigint;
  equity: bigint;
  fundingPaid: bigint;
  takenAt: Date;
}

export interface MarginTransferRecord {
  venue: string;
  direction: "to_venue" | "from_venue";
  amount: bigint;
  status: "done" | "failed";
  error: string | null;
  at: Date;
}

export interface FundingRecord {
  venue: string;
  pair: Pair;
  amount: bigint;
  paidAt: Date;
}

export interface HedgeStore {
  saveOrder(o: OrderRecord): Promise<void>;
  /** Signed sum of all fills on a venue and pair (what our own records say we hold). */
  recordedPosition(venue: string, pair: Pair): Promise<bigint>;
  savePosition(p: PositionSnapshot): Promise<void>;
  lastPosition(venue: string, pair: Pair): Promise<PositionSnapshot | null>;
  saveMarginTransfer(t: MarginTransferRecord): Promise<void>;
  /** Saves funding payments not seen before (same venue, pair and time). */
  saveFunding(f: FundingRecord[]): Promise<void>;
}

export class MemoryHedgeStore implements HedgeStore {
  readonly orders: OrderRecord[] = [];
  readonly positions: PositionSnapshot[] = [];
  readonly marginTransfers: MarginTransferRecord[] = [];
  readonly funding: FundingRecord[] = [];

  async saveOrder(o: OrderRecord) {
    this.orders.push(o);
  }
  async recordedPosition(venue: string, pair: Pair) {
    let pos = 0n;
    for (const o of this.orders) {
      if (o.venue !== venue || o.pair !== pair) continue;
      pos += o.side === "buy" ? o.filled : -o.filled;
    }
    return pos;
  }
  async savePosition(p: PositionSnapshot) {
    this.positions.push(p);
  }
  async lastPosition(venue: string, pair: Pair) {
    for (let i = this.positions.length - 1; i >= 0; i--) {
      const p = this.positions[i]!;
      if (p.venue === venue && p.pair === pair) return p;
    }
    return null;
  }
  async saveMarginTransfer(t: MarginTransferRecord) {
    this.marginTransfers.push(t);
  }
  async saveFunding(f: FundingRecord[]) {
    for (const x of f) {
      const seen = this.funding.some(
        (y) =>
          y.venue === x.venue && y.pair === x.pair && y.paidAt.getTime() === x.paidAt.getTime(),
      );
      if (!seen) this.funding.push(x);
    }
  }
}

export type Severity = "soft" | "hard";

export interface RiskEventRecord {
  id: string;
  rule: string;
  /** What the rule is about: a pair, a venue, a feed, or "all". */
  subject: string;
  severity: Severity;
  value: string;
  threshold: string;
  action: string;
  status: "open" | "resolved";
  openedAt: Date;
  resolvedAt: Date | null;
  details?: Record<string, unknown>;
}

export interface RiskEventStore {
  open(e: Omit<RiskEventRecord, "id" | "status" | "resolvedAt">): Promise<RiskEventRecord>;
  resolve(id: string, at: Date): Promise<void>;
  openEvents(): Promise<RiskEventRecord[]>;
}

export class MemoryRiskEventStore implements RiskEventStore {
  readonly events: RiskEventRecord[] = [];
  #seq = 0;
  async open(e: Omit<RiskEventRecord, "id" | "status" | "resolvedAt">) {
    const rec: RiskEventRecord = {
      ...e,
      id: `risk-${++this.#seq}`,
      status: "open",
      resolvedAt: null,
    };
    this.events.push(rec);
    return rec;
  }
  async resolve(id: string, at: Date) {
    const e = this.events.find((x) => x.id === id);
    if (e && e.status === "open") {
      e.status = "resolved";
      e.resolvedAt = at;
    }
  }
  async openEvents() {
    return this.events.filter((e) => e.status === "open");
  }
}

export type LedgerType = "fee" | "hedge_result" | "funding" | "venue_fee" | "yield";

export interface LedgerRecord {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  lockKey: string;
  type: LedgerType;
  /** Signed USDC minor units: positive = earned by the book. */
  amount: bigint;
}

export interface LedgerStore {
  /** Posts entries; an entry for a (day, lock, type) already posted is left as it is. */
  post(entries: LedgerRecord[]): Promise<void>;
  entries(filter?: { day?: string; lockKey?: string }): Promise<LedgerRecord[]>;
}

export class MemoryLedgerStore implements LedgerStore {
  readonly rows: LedgerRecord[] = [];
  async post(entries: LedgerRecord[]) {
    for (const e of entries) {
      const dup = this.rows.some(
        (r) => r.day === e.day && r.lockKey === e.lockKey && r.type === e.type,
      );
      if (!dup) this.rows.push(e);
    }
  }
  async entries(filter: { day?: string; lockKey?: string } = {}) {
    return this.rows.filter(
      (r) =>
        (filter.day === undefined || r.day === filter.day) &&
        (filter.lockKey === undefined || r.lockKey === filter.lockKey),
    );
  }
}

export interface Mismatch {
  /** chain_vs_db: a lock differs; exposure: on-chain net vs the mirror; pool_reserve: the pool's reserves vs the active locks; venue_vs_fills: a venue position vs our fills. */
  kind: "chain_vs_db" | "exposure" | "pool_reserve" | "venue_vs_fills";
  subject: string;
  field: string;
  expected: string;
  actual: string;
}

export interface ReconciliationRecord {
  id: string;
  startedAt: Date;
  finishedAt: Date;
  ok: boolean;
  checked: { locks: number; pairs: number; venues: number };
  mismatches: Mismatch[];
  riskEventId: string | null;
}

export interface ReconciliationStore {
  save(r: ReconciliationRecord): Promise<void>;
}

/** A person's sign-off on a run with mismatches. */
export interface ReviewInput {
  actor: string;
  reason: string;
  at: Date;
}

export interface ReviewedRun extends ReconciliationRecord {
  reviewedBy: string | null;
  reviewReason: string | null;
  reviewedAt: Date | null;
}

export type ReviewResult =
  | { status: "reviewed"; run: ReviewedRun }
  | { status: "not_found" }
  | { status: "nothing_to_review" }
  | { status: "already_reviewed"; run: ReviewedRun };

/**
 * Reviewing a run is the only way its risk event closes (the risk monitor never closes
 * reconciliation events). It does not unpause: only ADMIN unpauses RiskManager, on-chain.
 */
export interface ReconciliationReviews {
  /** Runs with mismatches that nobody has reviewed yet, oldest first. */
  unreviewed(): Promise<ReviewedRun[]>;
  /** Mark the run reviewed, resolve its risk event and write the audit log, atomically. */
  review(id: string, input: ReviewInput): Promise<ReviewResult>;
}

export class MemoryReconciliationStore implements ReconciliationStore, ReconciliationReviews {
  readonly runs: ReviewedRun[] = [];
  readonly audit: Array<{ actor: string; action: string; target: string; reason: string }> = [];
  constructor(private readonly events?: RiskEventStore) {}
  async save(r: ReconciliationRecord) {
    this.runs.push({ ...r, reviewedBy: null, reviewReason: null, reviewedAt: null });
  }
  async unreviewed() {
    return this.runs.filter((r) => !r.ok && r.reviewedAt === null);
  }
  async review(id: string, input: ReviewInput): Promise<ReviewResult> {
    const run = this.runs.find((r) => r.id === id);
    if (run === undefined) return { status: "not_found" };
    if (run.ok) return { status: "nothing_to_review" };
    if (run.reviewedAt !== null) return { status: "already_reviewed", run };
    run.reviewedBy = input.actor;
    run.reviewReason = input.reason;
    run.reviewedAt = input.at;
    if (run.riskEventId !== null) await this.events?.resolve(run.riskEventId, input.at);
    this.audit.push({
      actor: input.actor,
      action: "reconciliation.review",
      target: `reconciliation_run:${id}`,
      reason: input.reason,
    });
    return { status: "reviewed", run };
  }
}
