/**
 * The hedge demo's quotes in memory: the real quote engine (@certa/quoting createQuote) on the
 * simulated market's feeds and venue, with in-memory stores and anvil's public test key as
 * PRICER (the signature is never sent anywhere).
 */
import {
  MemoryParamsStore,
  MemoryQuoteStore,
  MemoryRateLimiter,
  MemoryRiskReader,
  createQuote,
  createSigner,
  defaultParams,
} from "@certa/quoting";
import type { Address, Hex } from "viem";
import type { QuoteFn } from "../src/scenario-runner.js";

/** Anvil's well-known account 0: a public test key that holds nothing. */
const ANVIL_KEY_0: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const NO_LOCK_MANAGER: Address = "0x0000000000000000000000000000000000000001";
const CUSTOMER = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

export const engineQuote: QuoteFn = async ({ config, clock, priceFeeds, venue }, req) => {
  const q = await createQuote(
    {
      config,
      clock,
      priceFeeds,
      venue,
      risk: new MemoryRiskReader(config),
      signer: createSigner(ANVIL_KEY_0, config.chain.id, NO_LOCK_MANAGER),
      limiter: new MemoryRateLimiter(1_000),
      params: new MemoryParamsStore(defaultParams(config)),
      quotes: new MemoryQuoteStore(),
    },
    "hedge-demo",
    {
      pair: "USDC/EURC",
      side: req.side,
      usdcNotional: req.usdcNotional.toString(),
      tenorSeconds: req.tenorSeconds,
      customer: CUSTOMER,
    },
  );
  return {
    quoteId: q.quoteId,
    rate: BigInt(q.rateScaled),
    eurcAmount: BigInt(req.side === "sell_base" ? q.receiveAmount : q.deliverAmount),
    fee: BigInt(q.fee.amount),
    maturity: new Date(q.maturity * 1000),
    components: {
      spot: String(q.components.spot),
      forward: String(q.components.forward),
      hedgeCostBps: String(q.components.hedgeCostBps),
      bufferBps: String(q.components.bufferBps),
    },
  };
};
