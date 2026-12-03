/**
 * Quote-buffer widening on a soft breach (decision D4): k × multiplier, written as a normal
 * versioned pricing-params change by actor `risk-monitor`, with the breach as the reason and
 * an audit-log row, exactly as an admin change would be.
 *
 * Restoring divides k back only if k is still the value the monitor wrote. If someone changed
 * k while it was widened, their value stands and nothing is written.
 */
import type { Prisma, PrismaClient } from "@certa/db";
import type { Db } from "./prisma.js";

export const RISK_ACTOR = "risk-monitor";
const SCALE = 10n ** 18n;

/** Exact decimal string → bigint scaled by 1e18 (up to 18 decimals). */
export function toScaled(d: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(d);
  if (!m) throw new Error(`Not a decimal: ${d}`);
  return BigInt(m[1]!) * SCALE + BigInt((m[2] ?? "").padEnd(18, "0"));
}

/** bigint scaled by 1e18 → shortest exact decimal string. */
export function fromScaled(x: bigint): string {
  const whole = x / SCALE;
  const frac = (x % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

interface ParamsJson {
  model: { bufferK: string } & Record<string, unknown>;
  [k: string]: unknown;
}

export interface BufferControl {
  widen(reason: string): Promise<number | null>;
  restore(): Promise<number | null>;
}

export class PrismaBufferControl implements BufferControl {
  /** k the monitor last wrote, while widened. */
  #widenedK: string | null = null;
  /**
   * Whether a widening left by an earlier run has been adopted. Done on first use, so a
   * restart neither leaves k widened for good (restore found nothing to undo) nor widens an
   * already-widened k a second time.
   */
  #resumed = false;

  constructor(
    private readonly db: Db & { $transaction?: unknown },
    /** Params in force when no version has been written yet (the config default). */
    private readonly base: ParamsJson,
    private readonly multiplier: string,
  ) {}

  async #current(tx: Db): Promise<{ params: ParamsJson; actor: string | null }> {
    const row = await tx.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
    return row
      ? { params: row.params as unknown as ParamsJson, actor: row.actor }
      : { params: this.base, actor: null };
  }

  /** The params version and its audit_log row, in one transaction (or neither). */
  async #write(before: ParamsJson, after: ParamsJson, reason: string): Promise<number> {
    const work = (tx: Db) => this.#writeIn(tx, before, after, reason);
    // Inside a caller's transaction (a TransactionClient has no $transaction) run in it.
    return "$transaction" in this.db && typeof this.db.$transaction === "function"
      ? (this.db as PrismaClient).$transaction((tx) => work(tx))
      : work(this.db);
  }

  async #writeIn(tx: Db, before: ParamsJson, after: ParamsJson, reason: string): Promise<number> {
    const row = await tx.pricingParamVersion.create({
      data: { params: after as unknown as Prisma.InputJsonValue, actor: RISK_ACTOR, reason },
    });
    await tx.auditLog.create({
      data: {
        actor: RISK_ACTOR,
        action: "pricing.params.set",
        target: `pricing_param_version:${row.version}`,
        before: before as unknown as Prisma.InputJsonValue,
        after: after as unknown as Prisma.InputJsonValue,
        reason,
      },
    });
    return row.version;
  }

  /** Returns the new params version, or null when already widened. */
  async widen(reason: string): Promise<number | null> {
    await this.#resumeOnce();
    if (this.#widenedK !== null) return null;
    const { params } = await this.#current(this.db);
    const k = params.model.bufferK;
    const wide = fromScaled((toScaled(k) * toScaled(this.multiplier)) / SCALE);
    const after: ParamsJson = { ...params, model: { ...params.model, bufferK: wide } };
    const version = await this.#write(params, after, `widen buffer k ${k} → ${wide}: ${reason}`);
    this.#widenedK = wide;
    return version;
  }

  /** Returns the new params version, or null when nothing was written. */
  async restore(): Promise<number | null> {
    await this.#resumeOnce();
    if (this.#widenedK === null) return null;
    const { params } = await this.#current(this.db);
    const widened = this.#widenedK;
    if (params.model.bufferK !== widened) {
      this.#widenedK = null; // changed by someone else: their value stands
      return null;
    }
    const back = fromScaled((toScaled(widened) * SCALE) / toScaled(this.multiplier));
    const after: ParamsJson = { ...params, model: { ...params.model, bufferK: back } };
    // Forget the widening only once the restore is written: a failed write is retried.
    const version = await this.#write(
      params,
      after,
      `restore buffer k ${widened} → ${back}: no risk event open for the cool-down`,
    );
    this.#widenedK = null;
    return version;
  }

  async #resumeOnce(): Promise<void> {
    if (this.#resumed) return;
    await this.resume();
  }

  /** After a restart: adopt a widening this monitor left in force. Runs on first use too. */
  async resume(): Promise<void> {
    this.#resumed = true;
    const { params, actor } = await this.#current(this.db);
    if (actor === RISK_ACTOR) {
      const last = await this.db.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
      if (last?.reason.startsWith("widen buffer")) this.#widenedK = params.model.bufferK;
    }
  }
}
