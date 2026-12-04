/**
 * Price and sign a Stock Lock quote: shared by the page's /api/quote and the agents'
 * pay-per-quote /api/agent/quote.
 *
 * 1. Mirror the stock's Base mainnet NAV and multiplier into the Base Sepolia stand-ins.
 * 2. KYB-approve the wallet on-chain (the demo approves anyone outside the US).
 * 3. Price the product off the on-chain NAV, adjusted for market hours.
 * 4. Sign the EIP-712 StockQuote with the PRICER (operator) key.
 */
import {
  DIRECTION,
  PRODUCT,
  QuoteError,
  STOCK_QUOTE_TYPES,
  perShare,
  priceQuote,
  quoteToJson,
  stockIdOf,
  stockLockManagerAbi,
  stockQuoteDomain,
  type StockQuote,
  type StockQuoteJson,
} from "@certa/stock-locks";
import { BaseError, type Hash, type Hex } from "viem";
import { explainError } from "./errors";
import { syncStock } from "./mirror";
import type { QuoteRequest } from "./request";
import { loadNetwork, operatorAccount, operatorWallet, publicClient } from "./server";

export interface SignedQuote {
  quote: StockQuoteJson;
  signature: Hex;
  terms: {
    symbol: string;
    product: string;
    direction: string;
    market: { session: string; label: string; spreadBps: number };
    navPerToken: string;
    navPerShare: string;
    navUpdatedAt: number;
    multiplier: string;
    forwardPerShare: string;
    lowerPerShare: string;
    upperPerShare: string;
    usdcNotional: string;
    depositBps: string;
    feeBps: string;
    mirrorTxs: Hash[];
  };
}

export type QuoteResult =
  { ok: true; value: SignedQuote } | { ok: false; status: number; error: string };

const ZERO32 = `0x${"0".repeat(64)}` as const;

function randomNonce(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return BigInt(`0x${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`);
}

export async function signQuote(r: QuoteRequest): Promise<QuoteResult> {
  const loaded = loadNetwork();
  if (!loaded.ok) return { ok: false, status: 503, error: loaded.reason };
  const n = loaded.network;
  const operator = operatorAccount();
  if (!operator) return { ok: false, status: 503, error: "The demo's pricer is not configured." };
  const client = publicClient(n);
  const d = n.deployment;

  try {
    const { txs, market } = await syncStock(n, client, operator, r.stock.symbol);

    const approved = await client.readContract({
      address: d.stockLockManager,
      abi: stockLockManagerAbi,
      functionName: "kybApproved",
      args: [r.account],
    });
    if (!approved) {
      const wallet = operatorWallet(n, operator);
      const hash = await wallet.writeContract({
        account: operator,
        chain: wallet.chain,
        address: d.stockLockManager,
        abi: stockLockManagerAbi,
        functionName: "setKyb",
        args: [[r.account], true],
      });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
      if (receipt.status !== "success") throw new Error("KYB approval failed on-chain.");
      txs.push(hash);
    }

    const terms = priceQuote({
      product: r.product,
      direction: r.direction,
      stock: r.stock,
      shares: r.shares,
      nav: market.nav,
      multiplier: market.multiplier,
      navUpdatedAt: market.navUpdatedAt,
      oraclePaused: market.oraclePaused,
      maturity: r.maturity,
      eventTime: r.eventTime,
      protection: r.protection,
      nowMs: Date.now(),
    });

    const quote: StockQuote = {
      customer: r.account,
      stockId: stockIdOf(r.stock.symbol),
      product: PRODUCT[r.product],
      direction: DIRECTION[r.direction],
      quantity: terms.quantity,
      lowerStrike: terms.lowerStrike,
      upperStrike: terms.upperStrike,
      deposit: terms.deposit,
      fee: terms.fee,
      partnerMarkup: 0n,
      partnerId: ZERO32,
      eventTime: terms.eventTime,
      maturity: terms.maturity,
      expiry: terms.expiry,
      nonce: randomNonce(),
    };
    const signature = await operator.signTypedData({
      domain: stockQuoteDomain(n.chainId, d.stockLockManager),
      types: STOCK_QUOTE_TYPES,
      primaryType: "StockQuote",
      message: quote,
    });
    const m = market.multiplier;
    return {
      ok: true,
      value: {
        quote: quoteToJson(quote),
        signature,
        terms: {
          symbol: r.stock.symbol,
          product: r.product,
          direction: r.direction,
          market: {
            session: terms.market.session,
            label: terms.market.label,
            spreadBps: terms.spreadBps,
          },
          navPerToken: market.nav.toString(),
          navPerShare: perShare(market.nav, m).toString(),
          navUpdatedAt: market.navUpdatedAt,
          multiplier: m.toString(),
          forwardPerShare: perShare(terms.forward, m).toString(),
          lowerPerShare: perShare(terms.lowerStrike, m).toString(),
          upperPerShare: perShare(terms.upperStrike, m).toString(),
          usdcNotional: terms.usdcNotional.toString(),
          depositBps: terms.depositBps.toString(),
          feeBps: terms.feeBps.toString(),
          mirrorTxs: txs,
        },
      },
    };
  } catch (err) {
    if (err instanceof QuoteError) return { ok: false, status: 422, error: err.message };
    console.error("[stocks] quote failed:", err instanceof BaseError ? err.shortMessage : err);
    return { ok: false, status: 502, error: explainError(err) };
  }
}
