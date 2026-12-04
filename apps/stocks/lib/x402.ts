/**
 * x402 pay-per-quote for agents: each signed quote costs $0.001 in Circle USDC on Base
 * Sepolia, verified and settled through the public x402.org testnet facilitator (no key).
 * Payment settles only after the quote is signed (the route returns < 400), so a refused
 * quote costs nothing.
 *
 * X402_PAY_TO: where quote payments go (default: the operator's address).
 */
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { x402ResourceServer, type RouteConfig } from "@x402/next";
import { getAddress, isAddress, type Address } from "viem";
import { operatorAccount } from "./server";

export const AGENT_QUOTE_PRICE = "$0.001";
export const X402_NETWORK = "eip155:84532" as const;
export const X402_FACILITATOR = "https://x402.org/facilitator";

export function payTo(): Address | null {
  const configured = process.env.X402_PAY_TO;
  if (configured && isAddress(configured)) return getAddress(configured);
  return operatorAccount()?.address ?? null;
}

let server: x402ResourceServer | undefined;
export function resourceServer(): x402ResourceServer {
  server ??= new x402ResourceServer(new HTTPFacilitatorClient({ url: X402_FACILITATOR })).register(
    X402_NETWORK,
    new ExactEvmScheme(),
  );
  return server;
}

export function agentQuoteRoute(to: Address): RouteConfig {
  return {
    accepts: { scheme: "exact", price: AGENT_QUOTE_PRICE, network: X402_NETWORK, payTo: to },
    description:
      "A signed Certa Stock Lock quote (forward, earnings lock or zero-cost collar on a US stock, cash-settled in USDC on Base Sepolia). Not available to US persons.",
    mimeType: "application/json",
    serviceName: "Certa Stock Locks",
    tags: ["stocks", "forwards", "base", "testnet"],
  };
}
