/**
 * Margin manager: keep each venue's equity between the floor and the ceiling (as a share of
 * the hedge it carries, never less than the working minimum), topping up from the hedge
 * wallet or sweeping back to it, always to the target. The source is either a hedge wallet
 * (in memory with mock venues; decision D2) or the pool itself through the v1.2 HedgeVault
 * (VaultMarginSource), inside the vault's caps.
 */
import type { Clock, FxVenue } from "@certa/adapters";
import { divRound, money } from "@certa/money";
import type { Pair } from "@certa/types";
import type { Address } from "viem";
import type { HedgeVaultPort } from "./chain.js";
import { abs } from "./exposure.js";
import type { HedgeStore, MarginTransferRecord } from "./stores.js";

/** Where margin comes from and goes back to. */
export interface MarginSource {
  readonly name: string;
  balance(): Promise<bigint>;
  /** Move `amount` out of the wallet to the venue's account. */
  sendTo(venue: string, amount: bigint): Promise<void>;
  /** Record `amount` coming back from the venue. */
  receiveFrom(venue: string, amount: bigint): Promise<void>;
}

/** A hedge wallet in memory; `failing` makes every send fail (to test alerts). */
export class MemoryMarginSource implements MarginSource {
  readonly name = "hedge-wallet";
  failing = false;
  constructor(public balanceMinor: bigint) {}
  async balance() {
    return this.balanceMinor;
  }
  async sendTo(_venue: string, amount: bigint) {
    if (this.failing) throw new Error("hedge wallet transfer failed");
    if (amount > this.balanceMinor) throw new Error("hedge wallet balance too low");
    this.balanceMinor -= amount;
  }
  async receiveFrom(_venue: string, amount: bigint) {
    this.balanceMinor += amount;
  }
}

/**
 * Margin drawn from the pool through HedgeVault. A top-up is a HEDGER draw to the venue's
 * deposit address (which ADMIN must have allowlisted on the vault); money coming back is
 * repaid to the pool from the hedge wallet, where venue withdrawals land. The vault's caps
 * (20% outstanding, 5% a UTC day), its draw pause and pool liquidity bound every top-up: a
 * top-up over `drawableNow` fails before any transaction and is alerted as a failed top-up.
 * Losses are never booked here: ADMIN books a realised loss with HedgeVault.recordLoss.
 */
export class VaultMarginSource implements MarginSource {
  readonly name = "hedge-vault";
  constructor(
    private readonly vault: HedgeVaultPort,
    /** Venue name to the venue's USDC deposit address. */
    private readonly deposits: Readonly<Record<string, Address>>,
  ) {}

  /** Vault-funded venues: the ones with a deposit address. */
  get venues(): string[] {
    return Object.keys(this.deposits);
  }

  balance() {
    return this.vault.drawableNow();
  }

  async sendTo(venue: string, amount: bigint) {
    const to = this.deposits[venue];
    if (!to) throw new Error(`no deposit address for venue ${venue}`);
    const room = await this.vault.drawableNow();
    if (amount > room) {
      throw new Error(
        `hedge vault can draw only ${room} now (caps, draw pause or pool liquidity), ` +
          `asked for ${amount}`,
      );
    }
    await this.vault.draw(to, amount);
  }

  async receiveFrom(_venue: string, amount: bigint) {
    if (amount > 0n) await this.vault.repay(amount);
  }
}

export interface MarginOptions {
  floorBps: number;
  targetBps: number;
  ceilingBps: number;
  /**
   * Working margin a venue keeps even with a small or no position. Without it a flat venue
   * would be swept to zero and refuse the next hedge order. The floor and ceiling scale it by
   * the same ratios as the target, so a flat venue has a band too, not a single point.
   */
  minMarginMinor: bigint;
}

export interface VenueMargin {
  venue: string;
  reachable: boolean;
  /** Sum of |position| across pairs, base minor units. */
  hedgeSize: bigint;
  equity: bigint;
  /** equity / hedge size in bps, or null without a position. */
  ratioBps: bigint | null;
}

export interface MarginAction extends MarginTransferRecord {
  ratioBefore: bigint | null;
}

export interface MarginDeps {
  venues: readonly FxVenue[];
  source: MarginSource;
  store: HedgeStore;
  clock: Clock;
  pairs: readonly Pair[];
  options: MarginOptions;
}

export class MarginManager {
  constructor(private readonly d: MarginDeps) {}

  async levels(): Promise<VenueMargin[]> {
    const out: VenueMargin[] = [];
    for (const v of this.d.venues) {
      try {
        const acct = await v.getAccount();
        let hedgeSize = 0n;
        for (const pair of this.d.pairs) hedgeSize += abs((await v.getPosition(pair)).sizeMinor);
        const equity = acct.margin.minor + acct.unrealisedPnlMinor;
        const ratioBps = hedgeSize === 0n ? null : (equity * 10_000n) / hedgeSize;
        out.push({ venue: v.name, reachable: true, hedgeSize, equity, ratioBps });
      } catch {
        out.push({ venue: v.name, reachable: false, hedgeSize: 0n, equity: 0n, ratioBps: null });
      }
    }
    return out;
  }

  /** Top up or sweep every venue that is outside the band. Returns what was done. */
  async run(): Promise<MarginAction[]> {
    const { floorBps, targetBps, ceilingBps, minMarginMinor } = this.d.options;
    const max = (a: bigint, b: bigint) => (a > b ? a : b);
    const actions: MarginAction[] = [];
    for (const level of await this.levels()) {
      if (!level.reachable) continue;
      const venue = this.d.venues.find((v) => v.name === level.venue)!;
      const share = (bps: number) => divRound(level.hedgeSize * BigInt(bps), 10_000n, "ceil");
      const minAt = (bps: number) =>
        divRound(minMarginMinor * BigInt(bps), BigInt(targetBps), "ceil");
      const floor = max(share(floorBps), minAt(floorBps));
      const target = max(share(targetBps), minMarginMinor);
      const ceiling = max(share(ceilingBps), minAt(ceilingBps));
      if (level.equity < floor) {
        actions.push(await this.#topUp(venue, target - level.equity, level.ratioBps));
      } else if (level.equity > ceiling) {
        const acct = await venue.getAccount();
        // Only margin can leave, never unrealised profit.
        let excess = level.equity - target;
        if (excess > acct.margin.minor) excess = acct.margin.minor;
        if (excess > 0n) actions.push(await this.#sweep(venue, excess, level.ratioBps));
      }
    }
    return actions;
  }

  async #topUp(venue: FxVenue, amount: bigint, ratioBefore: bigint | null): Promise<MarginAction> {
    const at = this.d.clock.now();
    let status: "done" | "failed" = "done";
    let error: string | null = null;
    try {
      await this.d.source.sendTo(venue.name, amount);
      try {
        await venue.addMargin(money(amount, "USDC"));
      } catch (err) {
        // The venue refused it: return the funds to the wallet before reporting.
        await this.d.source.receiveFrom(venue.name, amount);
        throw err;
      }
    } catch (err) {
      status = "failed";
      error = err instanceof Error ? err.message : String(err);
    }
    const rec: MarginTransferRecord = {
      venue: venue.name,
      direction: "to_venue",
      amount,
      status,
      error,
      at,
    };
    await this.d.store.saveMarginTransfer(rec);
    return { ...rec, ratioBefore };
  }

  async #sweep(venue: FxVenue, amount: bigint, ratioBefore: bigint | null): Promise<MarginAction> {
    const at = this.d.clock.now();
    let status: "done" | "failed" = "done";
    let error: string | null = null;
    try {
      await venue.withdrawMargin(money(amount, "USDC"));
      await this.d.source.receiveFrom(venue.name, amount);
    } catch (err) {
      status = "failed";
      error = err instanceof Error ? err.message : String(err);
    }
    const rec: MarginTransferRecord = {
      venue: venue.name,
      direction: "from_venue",
      amount,
      status,
      error,
      at,
    };
    await this.d.store.saveMarginTransfer(rec);
    return { ...rec, ratioBefore };
  }
}
