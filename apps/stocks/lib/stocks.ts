/**
 * The stocks the demo offers. Each is a USDC pair on LockManager (`USDC/t<SYMBOL>`), priced
 * by two Pyth sources for the stock's 24/7 USD price (spot and EMA), as wired by
 * contracts/script/DeployStocks.s.sol. The tokens are testnet stand-ins (tAAPL, ...): no
 * tokenized-stock token exists on Base Sepolia, and they carry no shareholder rights.
 */
import { keccak256, toBytes, type Hex } from "viem";

export interface Stock {
  symbol: "AAPL" | "TSLA" | "NVDA";
  name: string;
  /** The test token standing in for the tokenized stock. */
  token: string;
  /** Pyth "Equity.Index.<X>/USD" (24/7) price id. */
  pythId: Hex;
  /** Annualised volatility the deposit is sized from (demo assumption). */
  vol: number;
  /** Annual dividend yield, taken off the cost of carry (demo assumption). */
  dividendYield: number;
}

export const STOCKS: readonly Stock[] = [
  {
    symbol: "AAPL",
    name: "Apple",
    token: "tAAPL",
    pythId: "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36",
    vol: 0.25,
    dividendYield: 0.004,
  },
  {
    symbol: "TSLA",
    name: "Tesla",
    token: "tTSLA",
    pythId: "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0",
    vol: 0.55,
    dividendYield: 0,
  },
  {
    symbol: "NVDA",
    name: "NVIDIA",
    token: "tNVDA",
    pythId: "0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852",
    vol: 0.45,
    dividendYield: 0.0003,
  },
];

export function stockBySymbol(symbol: string): Stock | undefined {
  return STOCKS.find((s) => s.symbol === symbol);
}

/** LockManager pair id: keccak256("USDC/tAAPL"). */
export function pairIdOf(stock: Pick<Stock, "token">): Hex {
  return keccak256(toBytes(`USDC/${stock.token}`));
}
