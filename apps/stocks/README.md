# Certa Stock Locks (demo)

Lock today's USDC price of a tokenized stock for a date 1–365 days out, against a 10–30%
deposit, with the Certa pool as counterparty and settlement on-chain. Built for the Base
Builder Quest "Stocks Maxxing Season" (track: Programmable Stock Markets). Submission kit:
[`docs/hackathons/base-stocks.md`](../../docs/hackathons/base-stocks.md).

**Testnet only, and plain about its stand-ins.**

- Chain: Base Sepolia (84532). Contracts: `packages/config` key `84532-sandbox`.
- Stocks: tAAPL, tTSLA and tNVDA are test tokens standing in for tokenized stocks, because
  no tokenized-stock token exists on Base Sepolia. They carry no shareholder rights.
- USDC: tUSDC, a test token with a public faucet, so the demo never depends on a CAPTCHA
  faucet. LockManager takes any 6-decimal USDC at deploy.
- Prices are real: Pyth's 24/7 equity feeds (`Equity.Index.AAPL/USD` etc.), read on-chain
  through `PythPriceFeed` (spot and EMA, which must agree within 3%), with staleness (10 min)
  and confidence (1%) checks.
- Not offered to US persons: quotes need a non-US confirmation, and US visitors (Vercel
  geolocation) get no quotes.

## How it works

| Step        | Where                                   | What                                                                                                                                                                                       |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Quote       | `app/api/quote/route.ts` (Vercel)       | Posts a fresh Pyth update from Hermes if the on-chain price is over 30 s old, KYB-approves the wallet, prices the forward (`lib/pricing.ts`), signs the EIP-712 quote with the PRICER key. |
| Lock        | the wallet                              | `LockManager.createLock(quote, signature)`: deposit to escrow, fee to the pool, pool capital reserved.                                                                                     |
| Time travel | `app/api/time-travel/route.ts` (Vercel) | `SandboxLockManager.advanceMaturity(lockId, now)` (TIME_TRAVEL role, demo deployment only).                                                                                                |
| Settle      | the wallet                              | `Settlement.settle(lockId)`: delivers the locked amount, pays the locked amount, returns the deposit.                                                                                      |

No VPS service, database or indexer: the page reads the chain directly.

## Server environment (encrypted Vercel variables)

| Variable                      | What                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `STOCKS_OPERATOR_PRIVATE_KEY` | Base-Sepolia-only key: PRICER, COMPLIANCE, KEEPER and TIME_TRAVEL on the demo deployment, plus test ETH. |
| `PYTH_API_KEY`                | Pyth Hermes key (Hermes requires one since Pyth's August 2026 upgrade). Without it, quotes are refused.  |
| `STOCKS_RPC_URL`              | Optional server RPC (default `https://sepolia.base.org`).                                                |

Locally they are read from the repo root's git-ignored `.env.base-sepolia`.

## Run it locally (anvil, MockPyth)

```bash
anvil --port 8546
```

```bash
cd contracts && FOUNDRY_PROFILE=base arc-forge script script/DeployStocksSandbox.s.sol --rpc-url http://127.0.0.1:8546 --broadcast
```

```bash
cast rpc anvil_setCode 0xcA11bde05977b3631167028862bE2a173976CA11 "$(cast code 0xcA11bde05977b3631167028862bE2a173976CA11 --rpc-url https://sepolia.base.org)" --rpc-url http://127.0.0.1:8546
```

Then start the `stocks-local` entry of `.claude/launch.json` (port 3005): it sets
`STOCKS_CHAIN=local`, the anvil RPC and anvil's public test key as the operator. On the local
chain a MockPyth stands in for Pyth and needs no Hermes key.

## Deploy

Contracts: `ENV_DIR=<main checkout> sh contracts/scripts/deploy-base-sepolia.sh` (deploys
`DeployStocksSandbox`, verifies on Blockscout, syncs `packages/config`). App: Vercel project
`certa-stocks` (team `parry22s-projects`, root `apps/stocks`), deployed from a clean
`git archive`.
