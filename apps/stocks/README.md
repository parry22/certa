# Certa Stock Locks (demo)

Lock a US stock's price for a date you choose: forwards, earnings locks and zero-cost
collars, priced from Chainlink's Base Tokenized Equities (Coinbase B20) NAV feeds,
cash-settled in USDC. Each lock is an ERC-721, and its settlement goes to whoever holds it.
Built for the Base Builder Quest "Stocks Maxxing Season" (track: Programmable Stock Markets).
Submission kit: [`docs/hackathons/base-stocks.md`](../../docs/hackathons/base-stocks.md).

**Testnet only, and plain about its stand-ins.**

- Chain: Base Sepolia (84532). Contracts: `packages/config` key `84532-sandbox`.
- Prices: Base Sepolia has no B20 feeds, so the demo deploys stand-ins with the mainnet
  interfaces and mirrors each stock's real Base mainnet NAV feed (answer and update time) and
  multiplier into them before quoting (`lib/mirror.ts`).
- Money: tUSDC, a test USDC with a faucet. A lock carries no shareholder rights.
- Not offered to US persons: quotes need a non-US confirmation, and US visitors (Vercel
  geolocation) get HTTP 451.

## How it works

| Step        | Where                                  | What                                                                                                                                                                        |
| ----------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quote       | `app/api/quote` (Vercel)               | Mirrors the mainnet NAV, KYB-approves the wallet, prices the product for the market session (`@certa/stock-locks`), signs the EIP-712 quote with the operator (PRICER) key. |
| Lock        | the wallet                             | `approve` and `StockLockManager.createLock(quote, sig)`, batched in one `wallet_sendCalls` on Base Account, with sponsored gas through `app/api/paymaster`.                 |
| Time travel | `app/api/time-travel` (Vercel)         | `SandboxStockLockManager.advanceMaturity(lockId, now)`, then republishes the mainnet NAV stamped now (demo deployment only).                                                |
| Settle      | the wallet                             | `settle(lockId, roundId)` at the first NAV round at or after maturity; the page finds the round and approves any shortfall beyond the deposit.                              |
| Agents      | `app/api/agent/quote`, `mcp/server.ts` | The same quote for $0.001 over x402, and an MCP server with `quote`, `lock`, `settle`, `positions`, `faucet` and `time_travel`.                                             |

Also: NFT metadata at `app/api/locks/[id]`, a mini app manifest at
`app/.well-known/farcaster.json`, icon and OG images, and `app/api/market` (what a quote is
priced from). No VPS service, database or indexer: the page reads the chain directly.

## Environment

Encrypted Vercel variables; locally read from the repo root's git-ignored `.env.base-sepolia`.

| Variable                                                                         | What                                                                                                             |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `STOCKS_OPERATOR_PRIVATE_KEY`                                                    | Base-Sepolia-only key: PRICER, COMPLIANCE, KEEPER, FEEDER and TIME_TRAVEL on the demo deployment, plus test ETH. |
| `NEXT_PUBLIC_BUILDER_CODE`                                                       | Base Builder Code, appended (ERC-8021) to every transaction.                                                     |
| `CDP_PAYMASTER_URL`                                                              | CDP paymaster for Base Sepolia. Server only, reached through `/api/paymaster`.                                   |
| `MINIAPP_ACCOUNT_HEADER`, `MINIAPP_ACCOUNT_PAYLOAD`, `MINIAPP_ACCOUNT_SIGNATURE` | The signed mini app account association.                                                                         |
| `X402_PAY_TO`                                                                    | Optional: where x402 quote fees go (default: the operator).                                                      |
| `STOCKS_RPC_URL`, `STOCKS_MAINNET_RPC_URL`                                       | Optional RPCs (defaults `https://sepolia.base.org`, `https://mainnet.base.org`).                                 |
| `NEXT_PUBLIC_SITE_URL`                                                           | Optional public origin for the manifest and embeds (default: the request's own origin).                          |

## MCP server

```bash
claude mcp add certa-stocks -- npx tsx apps/stocks/mcp/server.ts
```

Put the agent's settings in `apps/stocks/.env.agent` (git-ignored), never on a command line:
`AGENT_PRIVATE_KEY` (a fresh Base Sepolia test key with test ETH and Circle test USDC),
optionally `CERTA_STOCKS_URL`, `NEXT_PUBLIC_BUILDER_CODE`, and for a local chain
`STOCKS_CHAIN=local` and `CERTA_X402=off`. The workspace packages must be built first
(`pnpm turbo run build --filter @certa/stocks^...`). See `mcp/agent.ts` for every setting.

## Run it locally (anvil)

```bash
anvil --port 8546
```

```bash
pnpm --filter @certa/contracts deploy:stocks:local
```

```bash
cast rpc anvil_setCode 0xcA11bde05977b3631167028862bE2a173976CA11 "$(cast code 0xcA11bde05977b3631167028862bE2a173976CA11 --rpc-url https://sepolia.base.org)" --rpc-url http://127.0.0.1:8546
```

Then start the `stocks-local` entry of `.claude/launch.json` (port 3005): it sets
`STOCKS_CHAIN=local`, the anvil RPC and anvil's public test key as the operator. The first
quote for each stock mirrors its Base mainnet NAV onto anvil.

## Deploy

Contracts: `ENV_DIR=<main checkout> sh contracts/scripts/deploy-base-sepolia.sh` (deploys
`DeployStockLocksSandbox`, verifies on Blockscout, syncs `packages/config`). App: Vercel
project `certa-stocks` (team `parry22s-projects`, root `apps/stocks`), deployed from a clean
`git archive`.
