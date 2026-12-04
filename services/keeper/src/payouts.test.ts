import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { getAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createDb, type PrismaClient } from "@certa/db";
import type { Log } from "./jobs.js";
import { claimOwedPayouts, owedFromEvents, type PayoutChain } from "./payouts.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const EURC = "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a" as Address;
const USDC = "0x3600000000000000000000000000000000000000" as Address;
const randomAddress = () => getAddress(`0x${randomBytes(20).toString("hex")}`);

const log: Log & { lines: string[] } = {
  lines: [],
  info(_o, m) {
    this.lines.push(m);
  },
  warn(_o, m) {
    this.lines.push(m);
  },
  error(_o, m) {
    this.lines.push(m);
  },
};

describe("owedFromEvents", () => {
  it("nets deferred payouts against claims, per token and receiver", () => {
    const a = randomAddress();
    const b = randomAddress();
    const rows = [
      { name: "PaymentDeferred", args: { token: EURC, to: a.toLowerCase(), amount: "5" } },
      { name: "PaymentDeferred", args: { token: EURC, to: a, amount: "7" } },
      { name: "PaymentDeferred", args: { token: USDC, to: a, amount: "3" } },
      { name: "Claimed", args: { token: USDC, account: a, amount: "3" } },
      { name: "PaymentDeferred", args: { token: EURC, to: b, amount: "1" } },
      { name: "PayoutOwed", args: { token: EURC, receiver: b, amount: "1" } },
    ];
    expect(owedFromEvents(rows)).toEqual([
      { token: EURC, account: a, owed: 12n },
      { token: EURC, account: b, owed: 1n },
    ]);
  });
});

describe.skipIf(!url)("claimOwedPayouts", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  // Events of this test live on their own chain id, apart from other suites'.
  const chainId = 800_000 + Math.floor(Math.random() * 99_999);
  const key = `0x${randomBytes(32).toString("hex")}` as Hex;
  const managed = privateKeyToAccount(key).address;
  const ownWallet = randomAddress();

  beforeAll(async () => {
    db = createDb(url!);
    const org = await db.organisation.create({
      data: {
        name: "Payout test",
        mode: "test",
        partnerId: `0x${randomBytes(32).toString("hex")}`,
      },
    });
    await db.customer.create({
      data: {
        organisationId: org.id,
        mode: "test",
        name: "Managed",
        country: "DE",
        wallets: [],
        managedWallet: managed,
        managedKeyCipher: `sealed:${key}`,
      },
    });
    const ev = (name: string, args: object, i: number) => ({
      chainId,
      blockNumber: BigInt(i),
      txHash: `0x${randomBytes(32).toString("hex")}`,
      logIndex: 0,
      contract: "Settlement",
      name,
      args,
    });
    await db.chainEvent.createMany({
      data: [
        ev("PaymentDeferred", { token: EURC, to: managed, amount: "5506552" }, 1),
        ev("PaymentDeferred", { token: EURC, to: ownWallet, amount: "1000" }, 2),
      ],
    });
  });
  afterAll(() => db.$disconnect());

  function fakeChain(o: { claimable: bigint; held: bigint; fail?: boolean }) {
    const claims: Array<{ key: Hex; token: Address }> = [];
    const chain: PayoutChain = {
      chainId,
      claimable: async () => o.claimable,
      held: async () => o.held,
      async claim(k, token) {
        if (o.fail) throw new Error("NothingToClaim");
        claims.push({ key: k, token });
        return `0x${"ab".repeat(32)}` as Hex;
      },
    };
    return { chain, claims };
  }
  const open = (cipher: string) => cipher.replace(/^sealed:/, "") as Hex;

  it("waits while Settlement holds less than the payout", async () => {
    const { chain, claims } = fakeChain({ claimable: 5_506_552n, held: 5_506_551n });
    expect(await claimOwedPayouts(db, chain, open, log)).toEqual({
      claimed: 0,
      waiting: 1,
      failed: 0,
    });
    expect(claims).toEqual([]);
  });

  it("claims into the managed wallet once funded, and never for a wallet WeaveOS does not hold", async () => {
    const { chain, claims } = fakeChain({ claimable: 5_506_552n, held: 10_000_000n });
    expect(await claimOwedPayouts(db, chain, open, log)).toEqual({
      claimed: 1,
      waiting: 0,
      failed: 0,
    });
    expect(claims).toEqual([{ key, token: EURC }]);
  });

  it("skips a payout already claimed on-chain, and counts a refused claim as failed", async () => {
    const done = fakeChain({ claimable: 0n, held: 10_000_000n });
    expect((await claimOwedPayouts(db, done.chain, open, log)).claimed).toBe(0);
    expect(done.claims).toEqual([]);
    const refused = fakeChain({ claimable: 1n, held: 10_000_000n, fail: true });
    expect(await claimOwedPayouts(db, refused.chain, open, log)).toEqual({
      claimed: 0,
      waiting: 0,
      failed: 1,
    });
  });

  it("stops claiming once the indexer records the Claimed event", async () => {
    await db.chainEvent.create({
      data: {
        chainId,
        blockNumber: 3n,
        txHash: `0x${randomBytes(32).toString("hex")}`,
        logIndex: 0,
        contract: "Settlement",
        name: "Claimed",
        args: { token: EURC, account: managed, amount: "5506552" },
      },
    });
    let reads = 0;
    const { chain } = fakeChain({ claimable: 5_506_552n, held: 10_000_000n });
    chain.claimable = async () => {
      reads++;
      return 5_506_552n;
    };
    expect((await claimOwedPayouts(db, chain, open, log)).claimed).toBe(0);
    expect(reads).toBe(0);
  });

  it("claims what WindowSettlement owes from its own events, apart from Settlement's", async () => {
    await db.chainEvent.create({
      data: {
        chainId,
        blockNumber: 4n,
        txHash: `0x${randomBytes(32).toString("hex")}`,
        logIndex: 0,
        contract: "WindowSettlement",
        name: "PaymentDeferred",
        args: { token: USDC, to: managed, amount: "2500000" },
      },
    });
    // Settlement's payout is claimed already (above): nothing for the Settlement pass.
    const settlement = fakeChain({ claimable: 2_500_000n, held: 10_000_000n });
    expect((await claimOwedPayouts(db, settlement.chain, open, log)).claimed).toBe(0);
    const window = fakeChain({ claimable: 2_500_000n, held: 10_000_000n });
    window.chain.contract = "WindowSettlement";
    expect(await claimOwedPayouts(db, window.chain, open, log)).toEqual({
      claimed: 1,
      waiting: 0,
      failed: 0,
    });
    expect(window.claims).toEqual([{ key, token: USDC }]);
  });
});
