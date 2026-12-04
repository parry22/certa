/**
 * The stocks Certa Stock Locks offers: Coinbase B20 tokenized equities on Base, each priced by
 * its Chainlink "Base Tokenized Equities" NAV feed (api.coinbase.com/v1/tokenized-stocks/nav-feeds).
 * On Base Sepolia the contracts read stand-ins that mirror these mainnet feeds and tokens.
 */
import { keccak256, toBytes, type Address, type Hex } from "viem";

export type Symbol = "AAPL" | "TSLA" | "NVDA" | "GOOGL" | "META" | "AMZN" | "MSFT";

export interface Stock {
  symbol: Symbol;
  name: string;
  /** Base mainnet B20 token (8 decimals, `multiplier()`). */
  mainnetToken: Address;
  /** Base mainnet Chainlink NAV feed (8 decimals, total-return NAV per token). */
  mainnetFeed: Address;
  /** Annualised volatility (demo assumption) used for deposits and collars. */
  vol: number;
  /** Typical one-day move on an earnings release (demo assumption), as a fraction. */
  earningsMove: number;
}

export const STOCKS: readonly Stock[] = [
  {
    symbol: "AAPL",
    name: "Apple",
    mainnetToken: "0xb200000000000000000000C2e324d24d7eEcd1fb",
    mainnetFeed: "0x787f13dEa48Db0897CbCDD985de77809D837F988",
    vol: 0.25,
    earningsMove: 0.04,
  },
  {
    symbol: "TSLA",
    name: "Tesla",
    mainnetToken: "0xb2000000000000000000001e800a7f5189430cD0",
    mainnetFeed: "0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4",
    vol: 0.55,
    earningsMove: 0.09,
  },
  {
    symbol: "NVDA",
    name: "NVIDIA",
    mainnetToken: "0xb20000000000000000000078ee7ce2fE4908108C",
    mainnetFeed: "0x04689a41629776563E6822F76f2e57D148d28513",
    vol: 0.45,
    earningsMove: 0.07,
  },
  {
    symbol: "GOOGL",
    name: "Alphabet",
    mainnetToken: "0xb2000000000000000000002D0BA3164cc74f58B7",
    mainnetFeed: "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",
    vol: 0.3,
    earningsMove: 0.06,
  },
  {
    symbol: "META",
    name: "Meta",
    mainnetToken: "0xb2000000000000000000008bC8786B856E61707C",
    mainnetFeed: "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",
    vol: 0.38,
    earningsMove: 0.08,
  },
  {
    symbol: "AMZN",
    name: "Amazon",
    mainnetToken: "0xb200000000000000000000d9192b6B456483C2E8",
    mainnetFeed: "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295",
    vol: 0.32,
    earningsMove: 0.07,
  },
  {
    symbol: "MSFT",
    name: "Microsoft",
    mainnetToken: "0xB200000000000000000000Ab99cFa739E253872B",
    mainnetFeed: "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",
    vol: 0.24,
    earningsMove: 0.05,
  },
];

export function stockBySymbol(symbol: string): Stock | undefined {
  return STOCKS.find((s) => s.symbol === symbol.toUpperCase());
}

/** keccak256("AAPL"): the stock id the oracle and lock manager use. */
export function stockIdOf(symbol: string): Hex {
  return keccak256(toBytes(symbol));
}

export function stockById(id: Hex): Stock | undefined {
  return STOCKS.find((s) => stockIdOf(s.symbol) === id.toLowerCase());
}
