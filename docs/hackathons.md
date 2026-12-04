# Hackathons: one product, several chains (2026-12-04)

Owner request: show Certa at the Arbitrum Open House Dubai buildathon and the Base "Stocks
Maxxing" Builder Quest without forking the product or loading the VPS further. Decisions below
were taken on Claude's recommendation (owner: "any decisions which are your recommendations,
just take it and do it").

## The rule that keeps it tidy

**One codebase, one product core; a chain is a deployment, not a fork.** The contracts are
plain EVM and already keyed by chain id in `packages/config/src/deployments.json`
(`<chainId>-<profile>`). A hackathon adds a deployment entry and, at most, a thin product
surface, on a branch per event that merges back.

| Where       | What runs                                                           | Hosting                     |
| ----------- | ------------------------------------------------------------------- | --------------------------- |
| Arc testnet | The full sandbox: API, indexer, keeper, hedger, docs                | Alpha VPS (unchanged)       |
| Base        | Contracts on Base Sepolia + a demo app; quote signing in a function | Vercel only, no VPS service |
| Arbitrum    | Contracts on Arbitrum Sepolia + the same demo app pattern           | Vercel only, no VPS service |

No new indexer, hedger or database per chain: the hackathon demos read the chain directly and
sign quotes in a Vercel function with a per-chain testnet PRICER key. Hedging stays a mock and
is described, not run.

## Base: Builder Quest "Stocks Maxxing Season"

- **Deadline:** 11:59 PM UTC, 12 December 2026 (8 days from this plan). Testnet submissions
  are judged equally. Existing projects may enter if the submission says what was built during
  the quest. Projects that enable trading for US users are not eligible.
- **Track: "Programmable Stock Markets"** ($20,000 Base pool; asks for new market primitives:
  structured products, financing tools, market infrastructure).
- **Product iteration: Certa Stock Locks.** Lock today's USDC price of a tokenized stock for a
  date of your choosing (1–365 days), against a small deposit, with the pool as counterparty,
  settled on-chain at maturity. The same LockManager, pool, escrow and settlement; the pair is
  USDC against a tokenized stock, priced from Pyth's equity feeds on Base Sepolia (the FX
  stand-in feeds are replaced, not edited). Use case: a company or DAO that must buy (or sell)
  a stock position later locks the price now.
- **Must ship:** contracts on Base Sepolia, a one-page demo (connect, quote, lock, time-travel
  to maturity, settle), a non-US access notice, a public X post with a short video tagging
  @buildonbase, and the submission form. Post progress on X during the week for the $6,000
  build-in-public vote.
- **Not doing:** a token launch (partner launchpads are optional and off-brand for an FX
  hedging product), claims of shareholder rights, mainnet.

- **Status (2026-12-04):** built on branch `claude/hackathon-base-stock-locks-f5e859`; demo at
  <https://certa-stocks.vercel.app> (Vercel project `certa-stocks`); contracts deploy with
  `contracts/scripts/deploy-base-sepolia.sh` once the deployer has Base Sepolia ETH. Live
  prices need a Pyth Hermes API key (`PYTH_API_KEY`): Hermes has required one since Pyth's
  August 2026 upgrade. Submission kit: [`docs/hackathons/base-stocks.md`](hackathons/base-stocks.md).

## Arbitrum: Open House Dubai buildathon

- **Status:** a 3-week buildathon; tracks, prizes, dates and rules are "Announcing Soon". The
  earlier Open House buildathons (Singapore, London, São Paulo) were online with Solidity and
  Rust tracks. Register now; fix the angle when tracks are published.
- **Plan:** deploy the FX lock contracts to Arbitrum Sepolia unchanged, with the same demo-app
  pattern as Base. Publish the contracts, SDK and widget as an open-source repository
  (Apache-2.0) for the open-source angle; the services stay private. Stretch, if a Stylus
  track appears: the deposit and fee maths as a Stylus (Rust) library the contracts call.
- **After Base**, so the two never compete for the same days.

## What the owner does

- Base Sepolia and Arbitrum Sepolia test ETH for the deployer
  (`0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`) from a faucet that needs a sign-in or a
  CAPTCHA.
- Register for the Dubai buildathon; record the demo video and post on X (your account).
- Submit the Base form by 12 December.
- Get a Pyth API key at app.pyth.com and add it to the `certa-stocks` Vercel project as
  `PYTH_API_KEY` (sensitive).
