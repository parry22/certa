# Base Builder Quest "Stocks Maxxing Season": submission kit

**Project:** Certa Stock Locks. **Track:** Programmable Stock Markets. **Deadline:** 11:59 PM
UTC, 12 December 2026. **Network:** Base Sepolia (84532), testnet; testnet entries are judged
equally. Plan and rules: [`docs/hackathons.md`](../hackathons.md).

- Demo: <https://certa-stocks.vercel.app>
- Code: `apps/stocks`, `contracts/src/oracles/PythPriceFeed.sol`,
  `contracts/script/DeployStocks*.s.sol` (branch `claude/hackathon-base-stock-locks-f5e859`).
  The repository is private: share read access with the judges or attach a public mirror
  of the files listed under "Built during the quest".

## One-liner

Lock today's USDC price of a tokenized stock for any date up to a year out, against a 10–30%
deposit, with a liquidity pool as counterparty and on-chain settlement, priced from Pyth's
equity feeds on Base.

## Description (for the form, ~150 words)

Companies, DAOs and funds often know they must buy (or sell) a stock position later: a
treasury allocation next quarter, an employee share plan, a token-for-equity deal. Certa Stock
Locks lets them fix the price today. Pick AAPL, TSLA or NVDA and a date 1–365 days out; the
quote is today's Pyth price plus the cost of carry. Put down a deposit sized to the stock's
volatility (10–30%), and at maturity you pay the locked USDC and receive exactly the locked
shares, whatever the market did. Settlement never reads the oracle again, so a stale or wild
price cannot touch an existing lock; the pool reserves capital per lock and earns the fees.
It is a new market primitive, a cash-settled-at-par forward on tokenized stocks, built on
Certa's existing FX lock contracts with two Pyth sources per stock, staleness and
confidence checks. Testnet demo; not offered to US persons.

## Built during the quest (from 4 December 2026) vs before

| Before the quest (Certa FX rate locks, Arc testnet)                                                                                                                                                                                                                                                              | Built during the quest                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LockManager` (EIP-712 signed quotes, deposit, fee), `CertaPool` (ERC-4626 counterparty pool), `CollateralEscrow`, `Settlement`, `RiskManager`, `FeeRouter`, `OracleAdapter` (two sources, deviation and staleness checks), `SandboxLockManager` (time travel), the USDC/EURC product, its API, indexer and apps | `PythPriceFeed` (Pyth spot or EMA as an `OracleAdapter` source, with confidence, sign and exponent checks), `IPyth`, `TestToken`, `DeployStocks` / `DeployStocksSandbox` and the Base Sepolia deploy, Base Sepolia allowed for the sandbox, the stock forward pricing (carry, volatility-sized deposits), the `apps/stocks` demo (Vercel route handlers for Pyth refresh, KYB-by-attestation, quote signing and time travel), 20 new Forge tests and 17 app tests |

The lock contracts are reused unchanged: a chain is a deployment, not a fork.

## Architecture

```
Browser (wallet)                Vercel (apps/stocks)                     Base Sepolia
----------------                --------------------                     ------------
pick stock, side, date  ──►  POST /api/quote
                               1. US visitor? refuse (geo)
                               2. Hermes signed update ───────────────► Pyth.updatePriceFeeds
                               3. non-US confirmed ───────────────────► LockManager.setKyb
                               4. OracleAdapter.price ◄──────────────── PythPriceFeed spot + EMA
                               5. forward price, deposit, fee
                               6. EIP-712 sign (PRICER key)
createLock(quote, sig) ─────────────────────────────────────────────► LockManager
                                                                         ├ deposit → CollateralEscrow
                                                                         ├ fee → FeeRouter → CertaPool
                                                                         └ reserve → CertaPool, limits → RiskManager
"Time travel"          ──►  POST /api/time-travel ────────────────────► SandboxLockManager.advanceMaturity
settle(lockId)         ─────────────────────────────────────────────► Settlement (locked amounts, deposit back)
```

- Pair: `USDC/t<SYMBOL>`; rate = shares per USDC (18 decimals). Buying later = USDC delivered,
  shares received; selling later = the reverse.
- Oracle: per stock, two `PythPriceFeed`s on Pyth's `Equity.Index.<X>/USD` (24/7) feed, spot
  and EMA, inverted to shares per USDC; they must agree within 3%, each is refused if older
  than 10 minutes or if Pyth's confidence interval is over 1% of the price.
- Bounds on-chain: tenor 1–365 days, deposit 10–30%, fee ≤ 1%, quote within 8% of the oracle
  mid (the carry band), per-lock limit 10,000 USDC, pool utilisation ≤ 60%.
- Pricing (off-chain, `apps/stocks/lib/pricing.ts`): forward = spot × (1 + (4.5% − dividend
  yield) × years); deposit = volatility × √years, clamped to 10–30%; fee = 0.25% + 0.25%/year.
- No VPS service: the page reads the chain directly; the only server code is two Vercel route
  handlers holding a Base-Sepolia-only operator key.

Stand-ins, said plainly in the app and README: tUSDC is a test USDC with a faucet; tAAPL,
tTSLA and tNVDA are test tokens standing in for tokenized stocks (none exist on Base Sepolia)
and carry no shareholder rights. Prices are real Pyth prices.

## Contract addresses (Base Sepolia)

Filled from `contracts/deployments/84532-sandbox.json` after the deploy (blocked on test ETH
for the deployer `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`, see the checklist).

| Contract                                    | Address                                      |
| ------------------------------------------- | -------------------------------------------- |
| LockManager (SandboxLockManager)            | pending                                      |
| Settlement                                  | pending                                      |
| OracleAdapter                               | pending                                      |
| CertaPool                                   | pending                                      |
| CollateralEscrow                            | pending                                      |
| FeeRouter                                   | pending                                      |
| RiskManager                                 | pending                                      |
| PythPriceFeed AAPL / TSLA / NVDA            | pending                                      |
| tUSDC, tAAPL, tTSLA, tNVDA                  | pending                                      |
| Pyth (Base Sepolia)                         | `0xA2aa501b19aff244D90cc15a4Cf739D2725B5729` |
| Demo operator (PRICER, KEEPER, TIME_TRAVEL) | `0x42908e50C56AEAE7DBa72603bc7Ae4395d0Ff69e` |

## Demo video script (2 minutes)

| Time      | Screen                                                   | Say                                                                                                                           |
| --------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | certa-stocks.vercel.app hero                             | "Your company has to buy Apple stock in three months. Today it's $X. Certa Stock Locks lets you lock that price now."         |
| 0:15–0:25 | Non-US notice, wallet connect (Base Sepolia)             | "Base Sepolia, test tokens, not offered to US persons."                                                                       |
| 0:25–0:35 | Wallet card: Get tUSDC                                   | "Test USDC from the faucet."                                                                                                  |
| 0:35–1:00 | Pick AAPL, Buy later, 1,000 USDC, a date in March, quote | "The quote pulls a fresh Pyth price on-chain, adds the cost of carry, and sizes the deposit to Apple's volatility: 12%."      |
| 1:00–1:15 | Lock; wallet approves deposit + fee, then createLock     | "One signed quote, one transaction: deposit to escrow, fee to the pool, pool capital reserved."                               |
| 1:15–1:30 | Your locks: Time travel to maturity                      | "We can't wait three months on camera, so the sandbox moves the lock's maturity to now."                                      |
| 1:30–1:45 | Settle; balances update                                  | "I pay the locked 1,000 USDC and receive exactly the locked shares, plus my deposit back. Settlement never reads the oracle." |
| 1:45–2:00 | Contracts list on Basescan                               | "Same lock engine we built for FX, now a programmable market for tokenized stocks on Base. Certa."                            |

## X post (tag @buildonbase)

> Lock today's price of a stock you'll buy later.
>
> Certa Stock Locks: pick AAPL, TSLA or NVDA and a date up to a year out, put down a 10–30%
> deposit, and settle on-chain at the locked price, whatever the market does. Priced by
> @PythNetwork equity feeds on @base Sepolia.
>
> Built for @buildonbase Stocks Maxxing. Demo: certa-stocks.vercel.app
> (testnet, not for US persons)

Build-in-public posts during the week (for the $6,000 vote): the Pyth feed adapter and its
checks; the forward pricing (carry + volatility deposit); the time-travel demo clip.

## Submission form fields (prepare these)

The form's exact fields were not visible to us; these are the ones such forms ask, with the
values ready:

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
| Built during the quest vs existing code | the table above                                                                            |
| Team / contact                          | yours                                                                                      |
| Payout address                          | your Base address (not the testnet deployer)                                               |
| US eligibility                          | Not offered to US persons; US visitors get no quotes; non-US confirmation before any quote |
