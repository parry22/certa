/**
 * POST /api/quote: a signed Stock Lock quote.
 *
 * 1. Refuses US visitors (Vercel geolocation) and anyone who has not confirmed they are not
 *    a US person.
 * 2. Refreshes the stock's Pyth price on-chain from Hermes if it is older than 30 s.
 * 3. Approves the wallet on LockManager's KYB list (the demo's stand-in for onboarding:
 *    the non-US confirmation), once per wallet.
 * 4. Prices the forward off OracleAdapter's mid and signs the EIP-712 quote with the
 *    operator's PRICER key. The wallet then sends createLock itself.
 */
import { NextResponse } from "next/server";
import { BaseError, type Hex } from "viem";
import { lockManagerAbi, oracleAbi, pythAbi, SIDE } from "../../../lib/abi";
import { PriceUnavailableError, refreshPythPrice } from "../../../lib/prices";
import { QuoteError, priceQuote } from "../../../lib/pricing";
import { parseQuoteRequest } from "../../../lib/request";
import {
  loadNetwork,
  operatorAccount,
  operatorWallet,
  priceSource,
  publicClient,
  visitorCountry,
} from "../../../lib/server";
import { explainError } from "../../../lib/errors";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

function randomNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return BigInt("0x" + Buffer.from(bytes).toString("hex"));
}

export async function POST(req: Request) {
  if (visitorCountry(req.headers) === "US") {
    return fail(451, "Stock Locks is not available in the United States.");
  }
  const parsed = parseQuoteRequest(await req.json().catch(() => null));
  if (!parsed.ok) return fail(400, parsed.error);
  const { account, stock, side, usdcNotional, days } = parsed.value;

  const loaded = loadNetwork();
  if (!loaded.ok) return fail(503, loaded.reason);
  const n = loaded.network;
  const operator = operatorAccount();
  if (!operator) return fail(503, "The demo's quote signer is not configured.");
  const market = n.markets.find((m) => m.symbol === stock.symbol);
  if (!market) return fail(400, "Unknown stock.");

  const client = publicClient(n);
  const wallet = operatorWallet(n, operator);
  try {
    const block = await client.getBlock();
    const nowS = Number(block.timestamp);

    let pythTx: Hex | undefined;
    if (priceSource(n) === "hermes") {
      const r = await refreshPythPrice({
        client,
        wallet,
        pyth: n.contracts.pyth,
        id: market.pythId,
        apiKey: process.env.PYTH_API_KEY,
        nowS,
      });
      pythTx = r.hash;
    } else {
      // Local chain: MockPyth keeps its seeded price; re-publish it now so it is fresh.
      const p = await client.readContract({
        address: n.contracts.pyth,
        abi: pythAbi,
        functionName: "getPriceUnsafe",
        args: [market.pythId],
      });
      if (nowS - Number(p.publishTime) > 30) {
        const hash = await wallet.writeContract({
          account: operator,
          chain: wallet.chain,
          address: n.contracts.pyth,
          abi: pythAbi,
          functionName: "setBoth",
          args: [market.pythId, p.price, p.conf, p.expo],
        });
        await client.waitForTransactionReceipt({ hash });
      }
    }

    const approved = await client.readContract({
      address: n.contracts.lockManager,
      abi: lockManagerAbi,
      functionName: "kybApproved",
      args: [account],
    });
    if (!approved) {
      const hash = await wallet.writeContract({
        account: operator,
        chain: wallet.chain,
        address: n.contracts.lockManager,
        abi: lockManagerAbi,
        functionName: "setKyb",
        args: [[account], true],
      });
      await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
    }

    const midRate = await client.readContract({
      address: n.contracts.oracle,
      abi: oracleAbi,
      functionName: "price",
      args: [market.pairId],
    });
    const terms = priceQuote({
      side,
      usdcNotional,
      days,
      midRate,
      vol: stock.vol,
      dividendYield: stock.dividendYield,
      now: BigInt(nowS),
    });

    const quote = {
      customer: account,
      receiver: account,
      pairId: market.pairId,
      side: SIDE[side],
      deliverAmount: terms.deliverAmount,
      receiveAmount: terms.receiveAmount,
      rate: terms.rate,
      fee: terms.fee,
      partnerMarkup: 0n,
      deposit: terms.deposit,
      maturity: terms.maturity,
      expiry: terms.expiry,
      nonce: randomNonce(),
      partnerId: `0x${"0".repeat(64)}` as Hex,
    };
    const signature = await operator.signTypedData({
      domain: {
        name: "Certa LockManager",
        version: "1",
        chainId: n.chainId,
        verifyingContract: n.contracts.lockManager,
      },
      types: {
        Quote: [
          { name: "customer", type: "address" },
          { name: "receiver", type: "address" },
          { name: "pairId", type: "bytes32" },
          { name: "side", type: "uint8" },
          { name: "deliverAmount", type: "uint256" },
          { name: "receiveAmount", type: "uint256" },
          { name: "rate", type: "uint256" },
          { name: "fee", type: "uint256" },
          { name: "partnerMarkup", type: "uint256" },
          { name: "deposit", type: "uint256" },
          { name: "maturity", type: "uint64" },
          { name: "expiry", type: "uint64" },
          { name: "nonce", type: "uint256" },
          { name: "partnerId", type: "bytes32" },
        ],
      },
      primaryType: "Quote",
      message: quote,
    });

    const str = (v: bigint) => v.toString();
    return NextResponse.json({
      quote: {
        ...quote,
        deliverAmount: str(quote.deliverAmount),
        receiveAmount: str(quote.receiveAmount),
        rate: str(quote.rate),
        fee: str(quote.fee),
        partnerMarkup: "0",
        deposit: str(quote.deposit),
        maturity: str(quote.maturity),
        expiry: str(quote.expiry),
        nonce: str(quote.nonce),
      },
      signature,
      display: {
        symbol: stock.symbol,
        token: stock.token,
        side,
        spotPrice: str(terms.spotPrice),
        forwardPrice: str(terms.forwardPrice),
        carryBps: str(terms.carryBps),
        shares: str(terms.shares),
        depositBps: str(terms.depositBps),
        feeBps: str(terms.feeBps),
        pythTx: pythTx ?? null,
      },
    });
  } catch (err) {
    if (err instanceof QuoteError || err instanceof PriceUnavailableError) {
      return fail(err instanceof QuoteError ? 400 : 503, err.message);
    }
    console.error("[stocks] quote failed:", err instanceof BaseError ? err.shortMessage : err);
    return fail(502, explainError(err));
  }
}
