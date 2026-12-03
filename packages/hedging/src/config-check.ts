/**
 * Config vs chain. `@certa/config` repeats limits the contracts enforce (RiskManager limits,
 * the pool's withdrawal notice, LockManager's reserve, OracleAdapter's feed staleness). The
 * quoting and API code reads the config copy, so if the two drift apart quotes promise what the
 * chain refuses, or the other way round.
 *
 * The risk worker reads the chain at start and every hour and compares. Each field that differs
 * opens a soft risk event (alert by email and Slack, no page) naming the field, the config value
 * and the chain value; it resolves when they match again. It never pauses and never widens quote
 * buffers: the fix is a config change or an ADMIN transaction, by a person.
 */
import type { Clock } from "@certa/adapters";
import type { CertaConfig } from "@certa/config";
import type { Pair } from "@certa/types";
import type { LoopLog } from "./loops.js";
import { CONFIG_DRIFT_RULE, type RiskActions } from "./risk-monitor.js";
import type { RiskEventRecord, RiskEventStore } from "./stores.js";

export const CONFIG_CHECK_INTERVAL_MS = 3_600_000;
const DAY_S = 86_400n;

/** The on-chain values the config repeats. */
export interface ChainParams {
  /** RiskManager.limits() */
  limits: {
    maxPerLock: bigint;
    maxPerCustomer: bigint;
    maxNetPerPair: bigint;
    maxUtilisationBps: number;
  };
  /** CertaPool.withdrawalNotice(), seconds. */
  withdrawalNoticeSeconds: bigint;
  /** LockManager.params().reserveBps */
  reserveBps: number;
  /** OracleAdapter.pairOracle(pair) per pair; null when OracleAdapter is not in the deployment. */
  oracles: Array<{ pair: Pair; primaryMaxStaleness: number; secondaryMaxStaleness: number }> | null;
}

export interface ChainParamsReader {
  read(): Promise<ChainParams>;
}

export interface ConfigDifference {
  /** The config field, e.g. risk.maxPerLockUsdcMinor. */
  field: string;
  /** Where the chain value comes from. */
  source: string;
  config: string;
  chain: string;
}

type Checked = Pick<CertaConfig, "risk" | "pricing">;

/** Every field where the config and the chain differ. */
export function configDifferences(c: Checked, p: ChainParams): ConfigDifference[] {
  const out: ConfigDifference[] = [];
  const cmp = (field: string, source: string, config: string, chain: string) => {
    if (config !== chain) out.push({ field, source, config, chain });
  };
  const limits = "RiskManager.limits()";
  cmp(
    "risk.maxPerLockUsdcMinor",
    `${limits}.maxPerLock`,
    BigInt(c.risk.maxPerLockUsdcMinor).toString(),
    p.limits.maxPerLock.toString(),
  );
  cmp(
    "risk.maxPerCustomerUsdcMinor",
    `${limits}.maxPerCustomer`,
    BigInt(c.risk.maxPerCustomerUsdcMinor).toString(),
    p.limits.maxPerCustomer.toString(),
  );
  cmp(
    "risk.maxNetPerPairUsdcMinor",
    `${limits}.maxNetPerPair`,
    BigInt(c.risk.maxNetPerPairUsdcMinor).toString(),
    p.limits.maxNetPerPair.toString(),
  );
  cmp(
    "risk.maxPoolUtilisationBps",
    `${limits}.maxUtilisationBps`,
    String(c.risk.maxPoolUtilisationBps),
    String(p.limits.maxUtilisationBps),
  );
  const noticeS = BigInt(c.risk.poolWithdrawNoticeDays) * DAY_S;
  if (noticeS !== p.withdrawalNoticeSeconds) {
    out.push({
      field: "risk.poolWithdrawNoticeDays",
      source: "CertaPool.withdrawalNotice()",
      config: `${c.risk.poolWithdrawNoticeDays} days (${noticeS} s)`,
      chain: `${p.withdrawalNoticeSeconds} s`,
    });
  }
  cmp(
    "risk.poolReserveBps",
    "LockManager.params().reserveBps",
    String(c.risk.poolReserveBps),
    String(p.reserveBps),
  );
  for (const o of p.oracles ?? []) {
    for (const [which, value] of [
      ["primary", o.primaryMaxStaleness],
      ["secondary", o.secondaryMaxStaleness],
    ] as const) {
      cmp(
        "pricing.onchainMaxFeedStalenessSeconds",
        `OracleAdapter.pairOracle(${o.pair}).${which}.maxStaleness`,
        String(c.pricing.onchainMaxFeedStalenessSeconds),
        String(value),
      );
    }
  }
  return out;
}

/** The event subject: the field, plus the source when one field has several on-chain copies. */
const subjectOf = (d: ConfigDifference) =>
  d.field === "pricing.onchainMaxFeedStalenessSeconds" ? `${d.field} ${d.source}` : d.field;

export interface ConfigCheckStatus {
  /** When the chain was last read successfully. */
  checkedAt: string | null;
  /** true: all match; false: some differ; null: not checked yet, or the last read failed. */
  ok: boolean | null;
  /** The differences found at the last successful read. */
  differences: ConfigDifference[];
  error: string | null;
}

export interface ConfigChainCheckDeps {
  reader: ChainParamsReader;
  config: Checked;
  events: RiskEventStore;
  /** Email and Slack; never a page. */
  alerts: Pick<RiskActions, "alert" | "resolved">;
  clock: Clock;
  log?: LoopLog;
}

export class ConfigChainCheck {
  /** Open events by subject; null until adopted from the store. */
  #open: Map<string, RiskEventRecord> | null = null;
  #status: ConfigCheckStatus = { checkedAt: null, ok: null, differences: [], error: null };
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(private readonly d: ConfigChainCheckDeps) {}

  status(): ConfigCheckStatus {
    return { ...this.#status, differences: [...this.#status.differences] };
  }

  async run(): Promise<ConfigCheckStatus> {
    if (this.#running) return this.status();
    this.#running = true;
    try {
      return await this.#run();
    } finally {
      this.#running = false;
    }
  }

  async #run(): Promise<ConfigCheckStatus> {
    const at = this.d.clock.now();
    let params: ChainParams;
    try {
      params = await this.d.reader.read();
    } catch (err) {
      // Events stay as they are: an unreadable chain says nothing about drift.
      this.#status = { ...this.#status, ok: null, error: "chain read failed" };
      this.d.log?.error({ err }, "config-vs-chain check: chain read failed");
      return this.status();
    }
    const diffs = configDifferences(this.d.config, params);
    if (this.#open === null) {
      // Adopt events left open by an earlier run, so a restart does not open duplicates.
      this.#open = new Map();
      for (const e of await this.d.events.openEvents()) {
        if (e.rule === CONFIG_DRIFT_RULE) this.#open.set(e.subject, e);
      }
    }
    const live = new Map(diffs.map((x) => [subjectOf(x), x]));
    for (const [subject, e] of [...this.#open]) {
      if (live.has(subject)) continue;
      await this.d.events.resolve(e.id, at);
      this.#open.delete(subject);
      await this.d.alerts.resolved({ ...e, status: "resolved", resolvedAt: at });
      this.d.log?.info({ field: subject }, "config matches the chain again");
    }
    for (const [subject, x] of live) {
      if (this.#open.has(subject)) continue;
      const event = await this.d.events.open({
        rule: CONFIG_DRIFT_RULE,
        subject,
        severity: "soft",
        value: `chain ${x.chain} (${x.source})`,
        threshold: `config ${x.config}`,
        action: "alert only (never pauses): change the config or the contract to match",
        openedAt: at,
        details: { ...x },
      });
      this.#open.set(subject, event);
      this.d.log?.error({ difference: x }, "config differs from the chain");
      await this.d.alerts.alert(event, { page: false });
    }
    this.#status = {
      checkedAt: at.toISOString(),
      ok: diffs.length === 0,
      differences: diffs,
      error: null,
    };
    return this.status();
  }

  /** Check now and every `intervalMs` (an hour by default). */
  start(intervalMs = CONFIG_CHECK_INTERVAL_MS): void {
    const go = () => {
      this.run().catch((err) => this.d.log?.error({ err }, "config-vs-chain check failed"));
    };
    go();
    this.#timer = setInterval(go, intervalMs);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
