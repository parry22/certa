# Base Builder Quest "Stocks Maxxing Season": submission kit

**Project:** Certa Stock Locks. **Track:** Programmable Stock Markets. **Deadline:** 11:59 PM
UTC, 12 December 2026. **Network:** Base Sepolia (84532), testnet; testnet entries are judged
equally. Plan and rules: [`docs/hackathons.md`](../hackathons.md), Base section.

- Demo: <https://certa-stocks.vercel.app>
- Code (branch `claude/hackathon-base-stock-locks-f5e859`): `contracts/src/stocks/`,
  `contracts/src/sandbox/SandboxStockLockManager.sol`, `contracts/script/DeployStockLocks*.s.sol`,
  `contracts/test/stocks/`, `packages/stock-locks` (the SDK), `apps/stocks` (the app, its
  Vercel routes and the MCP server). The repository is private: share read access with the
  judges or attach a public mirror of the files listed under "Built during the quest".

## One-liner

Lock a US stock's price for a date you choose: forwards, earnings locks and zero-cost
collars, priced from Chainlink's Base Tokenized Equities (Coinbase B20) NAV feeds,
cash-settled in USDC, each lock an NFT you can hand on.

## Description (for the form, ~150 words)

Companies, funds and agents often know they will buy or sell a stock later: a treasury
allocation next quarter, a sale after an earnings release. Certa Stock Locks fixes the price
today. Pick AAPL, TSLA, NVDA, GOOGL, META, AMZN or MSFT and a date up to a year out. A
forward locks one price; an earnings lock spans the release; a zero-cost collar locks a band
whose other side is solved with Black's model so it costs nothing up front. All four products
are one primitive: per B20 token, long receives S − clamp(S, floor, cap). Prices come from
the Chainlink NAV feeds Coinbase uses for its B20 stocks, which include corporate actions;
quotes widen after hours and pause during a corporate action. Settlement takes the first NAV
published at or after maturity and pays the NFT's holder in USDC. Agents get an MCP server
and pay per quote with x402. Testnet demo; not offered to US persons; no shareholder rights.

## What is on chain (Base Sepolia)

- **`StockLockManager`** (ERC-721 "Certa Stock Lock", CSL): takes an EIP-712 quote signed by
  the pricer and checks it against the oracle (tenor 1–365 days, deposit 10–30%, fee ≤ 1.5%,
  strikes within 8% of the NAV, collar band within 40%, partner markup ≤ 1%). It takes the
  deposit to `CollateralEscrow`, routes the fee through `FeeRouter` to `CertaPool`, reserves
  pool capital and registers the risk with `RiskManager` (25,000 USDC per lock, 100,000 per
  customer, 250,000 net per stock, 60% pool utilisation). It then mints the lock NFT.
- **Settlement follows the holder.** `settle(lockId, roundId)` reads the NAV at the first
  feed round published at or after maturity; the previous round must be before it, so nobody
  picks the price by picking the time. It refuses while the B20 registry has the stock paused.
  A gain is paid from the settlement float with the deposit back. If the float is short, the
  gain is owed and paid later (pull payment). A loss comes out of the deposit first, and any
  rest is pulled from the holder. If the holder does not pay within the 48-hour grace,
  `settleDefault` sends the deposit to the float.
- **Corporate actions:** a lock is sized in B20 tokens (shares ÷ multiplier at lock) and
  settled on the NAV per token, which already includes splits and dividends. The
  multiplier at lock and at settlement are both recorded.
- **Transfers:** a lock NFT moves only between KYB-approved accounts (on by default,
  `setTransfersRestricted`). That is the hook for a regulated secondary market in forwards.
- **`B20NavOracle`:** per stock, the B20 token and its Chainlink NAV feed. It checks
  staleness (4 days, so a weekend passes) and the registry's pause, and finds the settlement
  round.

**Stand-ins, said plainly in the app:** Base Sepolia has no B20 tokens, registry or NAV
feeds, so the demo deploys `StandInB20Token`, `StandInB20Registry` and `MirroredNavFeed`
with the mainnet interfaces (`multiplier()`, `getOracleParams`, `AggregatorV3` with
`getRoundData`). They refuse to deploy on any chain but Base Sepolia and anvil. The demo
server reads each stock's real Base mainnet feed and multiplier and mirrors the answer and its
`updatedAt` into the stand-ins before it quotes. On Base mainnet the oracle would point at
the real feeds and tokens unchanged. Money is tUSDC, a test USDC with a faucet.

## Products (one primitive)

Per whole B20 token, with S the settlement NAV: long receives S − clamp(S, L, U); short the
opposite. Gains round down, losses round up.

| Product          | Strikes                                                                                                                        | Who it is for                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| Forward buy      | L = U = NAV × (1 + 4.5% × T), plus the spread                                                                                  | "Buy later at today's price"                |
| Forward sell     | the same, minus the spread                                                                                                     | "Lock your sale price"                      |
| Earnings lock    | a forward (or band) whose dates span an earnings release; maturity at the first close after it; deposit and fee cover the move | Hedging an earnings print                   |
| Zero-cost collar | long: cap = F(1 + p), floor solved; short: floor = F(1 − p), cap solved (Black's model, the spread as the edge)                | Downside floor paid for by giving up upside |

Market hours (NYSE calendar and holidays 2026–27, New York time) set the spread: 10 bps,
plus 15 bps in extended hours, 30 bps overnight and 75 bps when closed. Size limits drop
to 50% overnight and 25% when closed. Quotes pause if the registry pauses the stock or the
feed is over 4 days old. Maturities are the 16:00 New York close of a trading day.

## Base polish

- **Base Account** sign-in (`@base-org/account`), batched `wallet_sendCalls` (approve and
  createLock in one confirmation) with **sponsored gas** through `/api/paymaster`, a proxy that
  forwards only ERC-7677 methods for Base Sepolia to `CDP_PAYMASTER_URL`. Any injected
  wallet works too.
- **Builder Code** on every transaction: ERC-8021 data suffix from `NEXT_PUBLIC_BUILDER_CODE`.
  It is set on Base Account calls (`dataSuffix` capability), on injected-wallet transactions,
  on the server's operator transactions and on the MCP agent's.
- **Mini app:** `/.well-known/farcaster.json` (account association from `MINIAPP_*`
  variables), the `fc:miniapp` embed, `sdk.actions.ready()`, an icon and an OG image. Base's
  docs mark mini apps "Sunset", so this is a nice-to-have.
- **Non-US notice** on the page. Quotes need a non-US confirmation, US visitors (Vercel
  geolocation) get HTTP 451, and the footer says no shareholder rights and not advice.
- **NFT metadata** at `/api/locks/<id>`, so wallets and marketplaces show each lock.

## Agents (shown in the same demo; the track stays Programmable Stock Markets)

- **MCP server** (`apps/stocks/mcp/server.ts`, stdio): tools `quote`, `lock`, `settle` and
  `positions`, plus `faucet` and `time_travel` for the demo, over the `@certa/stock-locks`
  SDK. The agent key comes from the git-ignored `apps/stocks/.env.agent`, never a command line.
- **x402 pay-per-quote:** `POST /api/agent/quote` costs $0.001 in Circle USDC on Base Sepolia
  through the x402.org facilitator; the MCP server pays with `@x402/fetch`. It is settled
  only when a quote is returned.

## Built during the quest (from 4 December 2026) vs before

| Before the quest (Certa FX rate locks, Arc testnet)                                                                                                                                         | Built during the quest                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CertaPool` (ERC-4626), `CollateralEscrow`, `RiskManager`, `FeeRouter`, `PullPayer`, `TestToken`, the FX `LockManager` / `Settlement` / `OracleAdapter`, the USDC/EURC product and its apps | `StockLockManager` (ERC-721 locks, cash settlement, four products on one payoff), `SandboxStockLockManager`, `B20NavOracle`, the B20 interfaces and stand-ins (`StandInB20Token`, `StandInB20Registry`, `MirroredNavFeed`), `DeployStockLocks*`, 23 Forge tests; `@certa/stock-locks` (pricing, Black's model, market hours, client, 26 tests); `apps/stocks` (Base Account, paymaster proxy, Builder Codes, mainnet mirroring, mini app, x402, MCP server) |

The pool, escrow, risk and fee contracts are reused unchanged.

## Contract addresses (Base Sepolia)

Filled from `contracts/deployments/84532-sandbox.json` after the deploy, which waits on test
ETH for the deployer `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E` (see the checklist).

| Contract                                                        | Address |
| --------------------------------------------------------------- | ------- |
| StockLockManager (SandboxStockLockManager, ERC-721)             | pending |
| B20NavOracle                                                    | pending |
| B20 registry (stand-in)                                         | pending |
| NAV feeds, mirrored (AAPL, TSLA, NVDA, GOOGL, META, AMZN, MSFT) | pending |
| B20 tokens (stand-ins)                                          | pending |
| CertaPool, CollateralEscrow, RiskManager, FeeRouter             | pending |
| tUSDC                                                           | pending |

## Owner checklist

1. Send about **0.05 Base Sepolia ETH** to the deployer
   `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`. The deploy is about 26.5M gas, plus 0.01 ETH
   passed on to the operator for mirroring and time travel.
2. Then deploy: `ENV_DIR=<main checkout> OPERATOR_GAS_WEI=10000000000000000 sh
contracts/scripts/deploy-base-sepolia.sh`. It verifies on Blockscout and syncs
   `packages/config`. Commit the new `contracts/deployments/84532-sandbox.json`, then
   redeploy Vercel.
3. Vercel project `certa-stocks`, encrypted variables (straight into Vercel, never into a chat):
   - `NEXT_PUBLIC_BUILDER_CODE`: your Base Builder Code (base.dev).
   - `CDP_PAYMASTER_URL`: the CDP paymaster URL for Base Sepolia. In the CDP portal, allowlist
     `StockLockManager`, tUSDC and the feeds after the deploy.
   - `MINIAPP_ACCOUNT_HEADER`, `MINIAPP_ACCOUNT_PAYLOAD`, `MINIAPP_ACCOUNT_SIGNATURE`: sign
     the domain `certa-stocks.vercel.app` with the Base app's manifest tool.
   - Optional: `X402_PAY_TO` (where quote fees go; default the operator) and
     `STOCKS_MAINNET_RPC_URL` (default `https://mainnet.base.org`).
4. For the agent demo: a fresh test key in `apps/stocks/.env.agent`, funded with Base
   Sepolia ETH and Circle test USDC (a well-known dev key will not do: anvil's keys carry
   EIP-7702 delegations on Base Sepolia and x402 refuses their signatures).
5. Optional: an Etherscan API key for Basescan verification (Blockscout needs none).

## Demo video script (2 minutes)

| Time      | Screen                                             | Say                                                                                                                                              |
| --------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0:00–0:15 | Hero and non-US notice                             | "You'll buy Nvidia next quarter. Certa Stock Locks fixes the price today, on Base."                                                              |
| 0:15–0:30 | Sign in with Base Account, Get tUSDC               | "Passkey sign-in, gas sponsored, test USDC."                                                                                                     |
| 0:30–0:55 | NVDA, collar, 10 shares, June; the quote card      | "Chainlink's B20 NAV feed for Nvidia, mirrored from Base mainnet. A zero-cost collar: floor and cap solved so it costs nothing but the deposit." |
| 0:55–1:10 | Lock: one confirmation                             | "Approve and lock in one batched call. The lock is an NFT."                                                                                      |
| 1:10–1:25 | Transfer the NFT; the session label after hours    | "Hand it on and the settlement goes with it. After hours the spread widens; during a corporate action quotes pause."                             |
| 1:25–1:45 | Time travel, Settle, P&L in USDC                   | "We can't wait three months on camera, so the sandbox moves maturity to now. Settled at the first NAV after maturity, paid in USDC."             |
| 1:45–2:00 | Claude Code calling the MCP tools (quote via x402) | "Agents get the same thing over MCP and pay a tenth of a cent per quote with x402. Certa."                                                       |

## X post (tag @buildonbase)

> Lock a stock's price for the day you choose.
>
> Certa Stock Locks: forwards, earnings locks and zero-cost collars on AAPL, NVDA, TSLA and
> more, priced from @chainlink's Base Tokenized Equities feeds, cash-settled in USDC. Every
> lock is an NFT. Agents trade it over MCP + x402.
>
> Built for @buildonbase Stocks Maxxing. Demo: certa-stocks.vercel.app
> (testnet, not for US persons, no shareholder rights)

Build-in-public posts during the week (for the $6,000 vote): the first lock on Basescan; the
collar payoff chart; the market-hours spread; an agent hedging through MCP.

## Submission form fields (prepare these)

| Field                                   | Value                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| Project name                            | Certa Stock Locks                                                                          |
| Track                                   | Programmable Stock Markets                                                                 |
| One-liner / description                 | above                                                                                      |
| Demo URL                                | https://certa-stocks.vercel.app                                                            |
| Video                                   | the 2-minute video (upload, then link)                                                     |
| X post URL                              | your post tagging @buildonbase                                                             |
| Repository                              | private: grant judges access, or a public mirror of the quest files                        |
| Contracts / network                     | Base Sepolia, addresses above                                                              |
| Builder Code                            | yours (also on every transaction)                                                          |
| Built during the quest vs existing code | the table above                                                                            |
| Payout address                          | your Base address (not the testnet deployer)                                               |
| US eligibility                          | Not offered to US persons; US visitors get no quotes; non-US confirmation before any quote |
