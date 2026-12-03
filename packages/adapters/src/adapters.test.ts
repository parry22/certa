import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { formatRate, parseMoney, parseRate } from "@certa/money";
import {
  AdapterNotConfiguredError,
  AdapterUnavailableError,
  MOCK_BASE_RATES,
  MOCK_EMAIL_OUTBOX_LIMIT,
  MockEmail,
  MockKyb,
  MockPriceFeed,
  MockVenue,
  MockYieldSource,
  Scenario,
  SimClock,
  adapterKind,
  createAdapters,
  parseStep,
  type FxVenue,
} from "./index.js";

const env = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const PAIR = "USDC/EURC" as const;

describe("scenario parser", () => {
  it("parses the brief's example form", () => {
    expect(parseStep("USDC/EURC +3% at minute 5")).toEqual({
      atMs: 300_000,
      kind: "move",
      pair: PAIR,
      bps: 300,
    });
    expect(parseStep("USDC/EURC -1.5% at second 30")).toEqual({
      atMs: 30_000,
      kind: "move",
      pair: PAIR,
      bps: -150,
    });
    expect(parseStep("feed chainlink stale at minute 2")).toEqual({
      atMs: 120_000,
      kind: "feedStale",
      source: "chainlink",
    });
    expect(parseStep("feed chainlink live at minute 4")).toEqual({
      atMs: 240_000,
      kind: "feedLive",
      source: "chainlink",
    });
    expect(parseStep("venue down at minute 3 for 60 seconds")).toEqual({
      atMs: 180_000,
      kind: "venueDown",
      durationMs: 60_000,
    });
  });

  it("rejects unknown pairs and junk", () => {
    expect(() => parseStep("USDC/JPYC +1% at minute 1")).toThrow(/pair/);
    expect(() => parseStep("rates go up")).toThrow(/parse/);
  });
});

describe("mock price feeds", () => {
  it("move the rate exactly on schedule", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), { clock, scenario: ["USDC/EURC +3% at minute 5"] });
    const feed = a.priceFeeds[0]!;
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.918");
    clock.advanceMinutes(4);
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.918");
    clock.advanceMinutes(1);
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.94554");
  });

  it("freeze timestamp and price when stale", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: ["feed chainlink stale at minute 1", "USDC/EURC +1% at minute 2"],
    });
    const [chainlink, stablefx] = a.priceFeeds;
    clock.advanceMinutes(3);
    const stale = await chainlink!.getPrice(PAIR);
    const live = await stablefx!.getPrice(PAIR);
    expect(clock.now().getTime() - stale.updatedAt.getTime()).toBe(120_000);
    expect(formatRate(stale.rate)).toBe("0.918");
    expect(formatRate(live.rate)).toBe("0.92718");
  });

  it("ignore later skew and move steps while frozen", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: [
        "feed chainlink stale at minute 1",
        "feed chainlink skew +0.5% at minute 2",
        "USDC/EURC +1% at minute 3",
      ],
    });
    const chainlink = a.priceFeeds[0]!;
    clock.advanceMinutes(1);
    const frozen = await chainlink.getPrice(PAIR);
    clock.advanceMinutes(3);
    const later = await chainlink.getPrice(PAIR);
    expect(later.rate).toEqual(frozen.rate);
    expect(formatRate(later.rate)).toBe("0.918");
    expect(later.updatedAt).toEqual(frozen.updatedAt);
  });

  it("keep skew applied before the freeze, and catch up once live again", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: [
        "feed chainlink skew +1% at minute 0",
        "feed chainlink stale at minute 1",
        "feed chainlink skew +1% at minute 2",
        "USDC/EURC +1% at minute 3",
        "feed chainlink live at minute 5",
      ],
    });
    const chainlink = a.priceFeeds[0]!;
    clock.advanceMinutes(4);
    expect(formatRate((await chainlink.getPrice(PAIR)).rate)).toBe("0.92718");
    clock.advanceMinutes(1);
    const live = await chainlink.getPrice(PAIR);
    // 0.918 × 1.01 (move) × 1.02 (two skews)
    expect(formatRate(live.rate)).toBe("0.9457236");
    expect(live.updatedAt).toEqual(clock.now());
  });

  it("let two sources disagree", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: ["feed stablefx skew +0.2% at minute 0"],
    });
    const [c, s] = await Promise.all(a.priceFeeds.map((f) => f.getPrice(PAIR)));
    expect(s!.rate.scaled > c!.rate.scaled).toBe(true);
  });

  it("are deterministic", async () => {
    const run = async () => {
      const clock = new SimClock();
      const a = createAdapters(loadConfig(env), {
        clock,
        scenario: ["USDC/EURC -2% at minute 1", "USDC/EURC +0.5% at minute 2"],
      });
      clock.advanceMinutes(3);
      return (await a.priceFeeds[0]!.getPrice(PAIR)).rate.scaled;
    };
    expect(await run()).toBe(await run());
  });
});

describe("mock venue", () => {
  const setup = (scenario: string[] = []) => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), { clock, scenario });
    return { clock, venue: a.fxVenue as FxVenue };
  };

  it("fills orders, tracks position and charges fees from margin", async () => {
    const { venue } = setup();
    await venue.addMargin(parseMoney("2000", "USDC"));
    const order = await venue.placeOrder({
      pair: PAIR,
      side: "sell",
      size: parseMoney("10000", "USDC"),
    });
    expect(order.status).toBe("filled");
    expect(order.fee).toEqual(parseMoney("2", "USDC"));
    expect((await venue.getPosition(PAIR)).sizeMinor).toBe(-10_000_000_000n);
    expect(await venue.getMargin()).toEqual(parseMoney("1998", "USDC"));
  });

  it("refuses an order that grows the position past initial margin, but not one that reduces it", async () => {
    const { venue } = setup();
    const none = await venue.placeOrder({
      pair: PAIR,
      side: "sell",
      size: parseMoney("10000", "USDC"),
    });
    expect(none.status).toBe("failed");
    expect((await venue.getPosition(PAIR)).sizeMinor).toBe(0n);
    await venue.addMargin(parseMoney("1100", "USDC")); // 10% of $10K plus the fee
    expect(
      (await venue.placeOrder({ pair: PAIR, side: "sell", size: parseMoney("10000", "USDC") }))
        .status,
    ).toBe("filled");
    expect(
      (await venue.placeOrder({ pair: PAIR, side: "sell", size: parseMoney("1000", "USDC") }))
        .status,
    ).toBe("failed");
    expect(
      (await venue.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("4000", "USDC") }))
        .status,
    ).toBe("filled");
  });

  it("fills orders beyond depth only up to the depth, and nothing past the limit", async () => {
    const { venue } = setup();
    await venue.addMargin(parseMoney("1000000", "USDC"));
    const big = await venue.placeOrder({
      pair: PAIR,
      side: "buy",
      size: parseMoney("3000000", "USDC"),
    });
    expect(big.status).toBe("cancelled");
    expect(big.filled).toEqual(parseMoney("2000000", "USDC"));
    const limit = parseRate("0.9", "USDC", "EURC");
    const none = await venue.placeOrder({
      pair: PAIR,
      side: "buy",
      size: parseMoney("1", "USDC"),
      limitRate: limit,
    });
    expect(none.status).toBe("cancelled");
    expect(none.filled.minor).toBe(0n);
  });

  it("walks a linear book: average fill moves half the impact, a limit fills part", async () => {
    const clock = new SimClock();
    const scenario = new Scenario(clock);
    const feed = new MockPriceFeed(scenario, "f", MOCK_BASE_RATES);
    const venue = new MockVenue(scenario, feed, {
      depth: parseMoney("1000000", "USDC"),
      slippageAtDepthBps: 10n,
      feeBps: 0n,
      initialMargin: parseMoney("1000000", "USDC"),
    });
    // 1M at full depth: 10 bps impact at the end, 5 bps on average.
    const all = await venue.placeOrder({
      pair: PAIR,
      side: "buy",
      size: parseMoney("1000000", "USDC"),
    });
    expect(all.fillRate!.scaled).toBe(918_459_000_000_000_000n); // 0.918 × 1.0005
    // A limit 2 bps above mid fills a fifth of the depth.
    const venue2 = new MockVenue(scenario, feed, {
      depth: parseMoney("1000000", "USDC"),
      feeBps: 0n,
      initialMargin: parseMoney("1000000", "USDC"),
    });
    const part = await venue2.placeOrder({
      pair: PAIR,
      side: "sell",
      size: parseMoney("500000", "USDC"),
      limitRate: { scaled: 917_816_400_000_000_000n, base: "USDC", quote: "EURC" }, // mid − 2 bps
    });
    expect(part.status).toBe("cancelled");
    expect(part.filled).toEqual(parseMoney("200000", "USDC"));
  });

  it("keeps a size-weighted entry and realises P&L in USDC when a position closes", async () => {
    const clock = new SimClock();
    const scenario = new Scenario(clock, ["USDC/EURC +1% at minute 1"]);
    const feed = new MockPriceFeed(scenario, "f", MOCK_BASE_RATES);
    const venue = new MockVenue(scenario, feed, {
      depth: parseMoney("100000000", "USDC"),
      slippageAtDepthBps: 0n,
      feeBps: 0n,
      fundingBps: 0,
    });
    await venue.addMargin(parseMoney("10000", "USDC"));
    await venue.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("100000", "USDC") });
    clock.advanceMinutes(1);
    // Long 100,000 USDC from 0.918 to 0.92718: worth 100,000 × 0.00918 / 0.92718 USDC.
    const acct = await venue.getAccount();
    expect(acct.unrealisedPnlMinor).toBe(990_099_009n);
    await venue.placeOrder({ pair: PAIR, side: "sell", size: parseMoney("100000", "USDC") });
    const closed = await venue.getAccount();
    expect(closed.totals.realisedPnlMinor).toBe(990_099_009n);
    expect(closed.margin.minor).toBe(10_000_000_000n + 990_099_009n);
    expect((await venue.getPosition(PAIR)).sizeMinor).toBe(0n);
  });

  it("pays funding into margin every hour (positive rate: longs pay)", async () => {
    const clock = new SimClock("2026-01-01T00:00:00Z");
    const scenario = new Scenario(clock);
    const feed = new MockPriceFeed(scenario, "f", MOCK_BASE_RATES);
    const venue = new MockVenue(scenario, feed, {
      fundingBps: 876,
      feeBps: 0n,
      slippageAtDepthBps: 0n,
    });
    await venue.addMargin(parseMoney("100000", "USDC"));
    await venue.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("1000000", "USDC") });
    clock.advance(2 * 3_600_000);
    const payments = await venue.getFundingPayments(new Date(0));
    // 1M × 8.76% a year = 10 USDC an hour.
    expect(payments.map((p) => p.amountMinor)).toEqual([-10_000_000n, -10_000_000n]);
    expect((await venue.getAccount()).totals.fundingMinor).toBe(-20_000_000n);
  });

  it("refuses margin withdrawals below the initial margin and liquidates under maintenance", async () => {
    const clock = new SimClock();
    const scenario = new Scenario(clock, ["USDC/EURC -6% at minute 1"]);
    const feed = new MockPriceFeed(scenario, "f", MOCK_BASE_RATES);
    const venue = new MockVenue(scenario, feed, {
      depth: parseMoney("100000000", "USDC"),
      slippageAtDepthBps: 0n,
      feeBps: 0n,
      fundingBps: 0,
    });
    await venue.addMargin(parseMoney("10000", "USDC"));
    await venue.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("100000", "USDC") });
    await expect(venue.withdrawMargin(parseMoney("1", "USDC"))).rejects.toThrow(
      /too little margin/,
    );
    clock.advanceMinutes(1);
    expect((await venue.getPosition(PAIR)).sizeMinor).toBe(0n);
    expect(venue.liquidations).toBe(1);
  });

  it("takes one venue down by name", async () => {
    const clock = new SimClock();
    const scenario = new Scenario(clock, ["venue alpha down at second 0 for 60 seconds"]);
    const feed = new MockPriceFeed(scenario, "f", MOCK_BASE_RATES);
    const alpha = new MockVenue(scenario, feed, { name: "alpha" });
    const beta = new MockVenue(scenario, feed, { name: "beta" });
    await expect(alpha.getMargin()).rejects.toThrow(AdapterUnavailableError);
    await expect(beta.getMargin()).resolves.toBeDefined();
  });

  it("goes down and comes back on schedule", async () => {
    const { clock, venue } = setup(["venue down at minute 1 for 60 seconds"]);
    clock.advanceMinutes(1);
    await expect(venue.getMargin()).rejects.toThrow(AdapterUnavailableError);
    clock.advance(60_000);
    await expect(venue.getMargin()).resolves.toBeDefined();
  });
});

describe("mock KYB, screening, email, yield", () => {
  it("KYB approves after the delay and rejects flagged companies", async () => {
    const clock = new SimClock();
    const kyb = new MockKyb(clock, 60_000);
    const ok = await kyb.startCheck({ customerId: "c1", company: "Acme", country: "DE" });
    const bad = await kyb.startCheck({ customerId: "c2", company: "REJECT Ltd", country: "DE" });
    expect((await kyb.getCase(ok.caseId)).status).toBe("kyb_pending");
    clock.advance(60_000);
    expect((await kyb.getCase(ok.caseId)).status).toBe("approved");
    expect((await kyb.getCase(bad.caseId)).status).toBe("rejected");
  });

  it("KYB cases survive a restart: another instance (the keeper) reads the same case", async () => {
    const clock = new SimClock();
    const started = await new MockKyb(clock, 60_000).startCheck({
      customerId: "c1",
      company: "Acme",
      country: "DE",
    });
    // A different process with a different configured delay: the case keeps its own.
    const other = new MockKyb(clock, 10 * 60_000);
    expect(await other.getCase(started.caseId)).toMatchObject({
      caseId: started.caseId,
      customerId: "c1",
      status: "kyb_pending",
    });
    clock.advance(60_000);
    expect((await other.getCase(started.caseId)).status).toBe("approved");
    await expect(other.getCase("mock-kyb-nonsense")).rejects.toThrow(/Unknown KYB case/);
  });

  it("yield accrues exactly with the clock", async () => {
    const clock = new SimClock();
    const y = new MockYieldSource(clock, 500);
    await y.deposit(parseMoney("100000", "USDC"));
    clock.advance(365 * 24 * 3_600_000);
    expect(await y.balance()).toEqual(parseMoney("105000", "USDC"));
  });

  it("yield is simple interest, whatever the polling frequency", async () => {
    const DAY = 24 * 3_600_000;
    const polled = async (pollEveryMs: number) => {
      const clock = new SimClock();
      const y = new MockYieldSource(clock, 500);
      await y.deposit(parseMoney("100000", "USDC"));
      for (let t = 0; t < 365 * DAY; t += pollEveryMs) {
        clock.advance(pollEveryMs);
        await y.balance();
      }
      return y.balance();
    };
    // Compounding daily would give ~105,126.75; simple interest is exactly 5%.
    expect(await polled(DAY)).toEqual(parseMoney("105000", "USDC"));
    expect(await polled(365 * DAY)).toEqual(parseMoney("105000", "USDC"));
    // An awkward amount polled every hour does not lose minor units to repeated flooring.
    const clock = new SimClock();
    const y = new MockYieldSource(clock, 450);
    await y.deposit(parseMoney("1.234567", "USDC"));
    for (let h = 0; h < 24 * 30; h++) {
      clock.advance(3_600_000);
      await y.balance();
    }
    // 1_234_567 × 450 × 30 / (10_000 × 365) = 4566.2… (hourly flooring would give 0)
    expect((await y.balance()).minor).toBe(1_234_567n + 4_566n);
  });

  it("yield settles interest on deposit and withdrawal without compounding it", async () => {
    const YEAR = 365 * 24 * 3_600_000;
    const clock = new SimClock();
    const y = new MockYieldSource(clock, 500);
    await y.deposit(parseMoney("100000", "USDC"));
    clock.advance(YEAR / 2);
    await y.deposit(parseMoney("100000", "USDC"));
    clock.advance(YEAR / 2);
    // 100k × 5% × 1y + 100k × 5% × 0.5y
    expect(await y.balance()).toEqual(parseMoney("207500", "USDC"));

    // Withdrawals take interest first; principal keeps earning the same simple rate.
    await y.withdraw(parseMoney("7500", "USDC"));
    expect(await y.balance()).toEqual(parseMoney("200000", "USDC"));
    clock.advance(YEAR);
    expect(await y.balance()).toEqual(parseMoney("210000", "USDC"));

    await y.withdraw(parseMoney("110000", "USDC"));
    expect(await y.balance()).toEqual(parseMoney("100000", "USDC"));
    clock.advance(YEAR);
    expect(await y.balance()).toEqual(parseMoney("105000", "USDC"));

    await expect(y.withdraw(parseMoney("105000.000001", "USDC"))).rejects.toThrow(/Insufficient/);
    await expect(y.deposit(parseMoney("1", "EURC"))).rejects.toThrow(/USDC/);
  });

  it("email mock records the outbox", async () => {
    const a = createAdapters(loadConfig(env));
    await a.email.send({ to: "ops@example.com", subject: "Hi", text: "Body" });
    expect((a.email as unknown as { outbox: unknown[] }).outbox).toHaveLength(1);
  });

  it("email mock keeps only the latest messages, with unique ids", async () => {
    const m = new MockEmail();
    for (let i = 1; i <= MOCK_EMAIL_OUTBOX_LIMIT + 5; i++) {
      await m.send({ to: `u${i}@example.com`, subject: "Hi", text: "Body" });
    }
    expect(m.outbox).toHaveLength(MOCK_EMAIL_OUTBOX_LIMIT);
    expect(m.outbox[0]).toMatchObject({ to: "u6@example.com", id: "mock-email-6" });
    expect(m.outbox.at(-1)!.id).toBe(`mock-email-${MOCK_EMAIL_OUTBOX_LIMIT + 5}`);
  });
});

describe("registry", () => {
  it("builds all mocks by default", () => {
    const a = createAdapters(loadConfig(env));
    for (const x of [
      ...a.priceFeeds,
      a.fxVenue,
      a.kyb,
      a.walletScreening,
      a.email,
      a.yieldSource,
    ]) {
      expect(adapterKind(x)).toBe("mock");
    }
  });

  it("switches one adapter to real by config alone", async () => {
    const a = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }));
    expect(adapterKind(a.fxVenue)).toBe("stub");
    expect(adapterKind(a.kyb)).toBe("mock");
    expect(() => a.fxVenue.getMargin()).toThrow(AdapterNotConfiguredError);
  });

  it("gives not-configured adapters a readable source and name, not a function", () => {
    const a = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_PRICE_FEED: "real" }));
    const feed = a.priceFeeds[0]!;
    expect(feed.source).toBe("priceFeed(not configured)");
    expect(`feed:${feed.source}`).toBe("feed:priceFeed(not configured)");
    expect(a.fxVenue.name).toBe("mock-venue");
    const venue = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" })).fxVenue;
    expect(venue.name).toBe("fxVenue(not configured)");
    expect(() => feed.getPrice(PAIR)).toThrow(AdapterNotConfiguredError);
  });

  it("uses a registered real factory when one exists", () => {
    const fake = { name: "fake-real" } as unknown as FxVenue;
    const a = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }), {
      real: { fxVenue: () => fake },
    });
    expect(a.fxVenue).toBe(fake);
    expect(adapterKind(a.fxVenue)).toBe("real");
  });

  it("switches every adapter to real by config alone", () => {
    const realEnv = Object.fromEntries(
      ["PRICE_FEED", "FX_VENUE", "KYB", "WALLET_SCREENING", "EMAIL", "YIELD_SOURCE"].map((k) => [
        `CERTA_ADAPTER_${k}`,
        "real",
      ]),
    );
    const a = createAdapters(loadConfig({ ...env, ...realEnv }));
    for (const x of [
      ...a.priceFeeds,
      a.fxVenue,
      a.kyb,
      a.walletScreening,
      a.email,
      a.yieldSource,
    ]) {
      expect(adapterKind(x)).toBe("stub");
    }
  });
});
