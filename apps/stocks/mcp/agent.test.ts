import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { describePosition, explainPaymentFailure, loadEnvFile, readConfig } from "./agent";

// A throwaway key, made for this test.
const KEY = generatePrivateKey();

describe("readConfig", () => {
  it("defaults to Base Sepolia, the hosted demo and x402-paid quotes", () => {
    const c = readConfig({});
    expect(c.chain.id).toBe(84532);
    expect(c.siteUrl).toBe("https://certa-stocks.vercel.app");
    expect(c.paidQuotes).toBe(true);
    expect(c.account).toBeNull();
    expect(c.builderSuffix).toBeUndefined();
  });

  it("reads the local chain, a free quote route and the agent key", () => {
    const c = readConfig({
      STOCKS_CHAIN: "local",
      CERTA_X402: "off",
      CERTA_STOCKS_URL: "http://localhost:3005/",
      AGENT_PRIVATE_KEY: KEY,
    });
    expect(c.chain.id).toBe(31337);
    expect(c.chain.contracts?.multicall3?.address).toBe(
      "0xcA11bde05977b3631167028862bE2a173976CA11",
    );
    expect(c.rpcUrl).toBe("http://127.0.0.1:8546");
    expect(c.siteUrl).toBe("http://localhost:3005");
    expect(c.paidQuotes).toBe(false);
    expect(c.account?.address).toBe(privateKeyToAccount(KEY).address);
  });

  it("refuses a malformed key without echoing it", () => {
    expect(() => readConfig({ AGENT_PRIVATE_KEY: "0x1234" })).toThrow(
      "AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte hex key.",
    );
  });

  it("turns a Builder Code into an ERC-8021 suffix and ignores a malformed one", () => {
    const suffix = readConfig({ NEXT_PUBLIC_BUILDER_CODE: "bc_demo" }).builderSuffix;
    expect(suffix?.endsWith("80218021802180218021802180218021")).toBe(true);
    expect(readConfig({ NEXT_PUBLIC_BUILDER_CODE: "no spaces" }).builderSuffix).toBeUndefined();
  });
});

describe("loadEnvFile", () => {
  it("fills unset variables and keeps ones already set", () => {
    const file = join(mkdtempSync(join(tmpdir(), "certa-agent-")), ".env.agent");
    writeFileSync(file, "# comment\nCERTA_TEST_A='from file'\nCERTA_TEST_B=from file\n");
    process.env.CERTA_TEST_B = "from env";
    loadEnvFile(file);
    expect(process.env.CERTA_TEST_A).toBe("from file");
    expect(process.env.CERTA_TEST_B).toBe("from env");
    delete process.env.CERTA_TEST_A;
    delete process.env.CERTA_TEST_B;
  });
});

describe("describePosition", () => {
  it("reports per-share strikes and shares through the multiplier", () => {
    const m = 2n * 10n ** 18n; // one token is two shares
    const d = describePosition({
      lockId: 7n,
      owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      creator: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      symbol: "AAPL",
      product: "forward",
      direction: "long",
      status: "Settled",
      createdAt: 0,
      eventTime: 0,
      maturity: 1_800_000_000,
      quantity: 5n * 10n ** 8n,
      lowerStrike: 400n * 10n ** 18n,
      upperStrike: 400n * 10n ** 18n,
      multiplierAtLock: m,
      usdcNotional: 2_000_000_000n,
      deposit: 200_000_000n,
      settlement: { nav: 420n * 10n ** 18n, multiplier: m, pnl: 100_000_000n, navUpdatedAt: 0 },
    });
    expect(d.shares).toBe("10.0000");
    expect(d.lowerPerShare).toBe("200.00");
    expect(d.settlement?.navPerShare).toBe("210.00");
    expect(d.settlement?.pnlUsdc).toBe("100.00");
    expect(d.eventTime).toBeNull();
  });
});

describe("explainPaymentFailure", () => {
  it("names the usual x402 refusals", () => {
    expect(explainPaymentFailure("invalid_exact_evm_insufficient_balance")).toMatch(
      /no Base Sepolia USDC/,
    );
    expect(explainPaymentFailure("invalid_exact_evm_signature")).toMatch(/EIP-7702/);
    expect(explainPaymentFailure(undefined)).toBe("The x402 payment for the quote failed.");
  });
});
