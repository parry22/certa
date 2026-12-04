# Hackathons: how Certa is presented on Base and on Arbitrum (2026-12-04)

Owner request: show Certa at the Base "Stocks Maxxing" Builder Quest and the Arbitrum Open
House Dubai online buildathon, shaped to what each ecosystem prioritises and to its tracks.
Deadlines are not a constraint (the team builds); decisions here are Claude's recommendations,
which the owner asked to adopt.

## The rule that keeps it tidy

**One codebase, one product core; a chain is a deployment plus a product surface, not a
fork.** The engine is the same everywhere: a signed quote, a deposit in escrow, a pool as
counterparty, a risk manager with caps, settlement at maturity, a fee router for partners.
Each ecosystem gets the asset and the story it cares about most:

| Ecosystem | Asset locked                  | Story                                           |
| --------- | ----------------------------- | ----------------------------------------------- |
| Arc       | USDC ↔ EURC                   | FX certainty for stablecoin businesses (as now) |
| Base      | USDC ↔ tokenized stocks (B20) | Lock a stock's price today, settle later        |
| Arbitrum  | USDC ↔ EUR stablecoin         | Open-source FX forwards for on-chain treasuries |

Arc keeps the full sandbox on the VPS. Base and Arbitrum run contracts on their test networks
with apps on Vercel; no new VPS services.

## Shared upgrades (both ecosystems reward them)

1. **Locks as ERC-721 positions.** Each lock is a transferable token: it can be sold, gifted,
   or posted as collateral elsewhere. Turns a product into a market primitive, which both
   judges look for. The deposit and settlement follow the token holder.
2. **Cash settlement by default, physical where allowed.** At maturity the difference is paid
   in USDC (no transfer-restricted asset moves); delivery of the asset itself is an option for
   eligible holders.
3. **An agent-ready interface.** An MCP server over the SDK (quote, lock, settle, positions)
   so any agent can hedge with Certa, plus pay-per-call quotes for agents (see Base below).
4. **Open source the protocol layer.** Contracts, SDK and widget in a public repository under
   Apache-2.0, with the existing unit, fuzz and invariant tests and CI badges; the services
   stay private.

## Base: Builder Quest "Stocks Maxxing Season"

What Base prioritises: tokenized stocks issued by Coinbase on Base (the B20 standard) with
Chainlink "Base Tokenized Equities" price feeds; consumer simplicity (Base Account: passkeys,
sponsored gas, USDC); attribution through Builder Codes; mini apps in the Base app; agents
(AgentKit, x402 payments); building in public on X. Rules: built on or meaningfully
integrating Base; testnet allowed; no trading for US users; no claims of shareholder rights;
a project may win only one track.

### Primary track: "Programmable Stock Markets" ($20,000)

**Certa Stock Locks: lock a stock's price today, settle on the day you choose.**

- **Price from Chainlink's Base Tokenized Equities feeds**, the oracle Coinbase chose for its
  own stocks. Quotes follow market hours: during closed hours the quote widens or pauses, and
  the B20 corporate-action multiplier (splits, dividends) is applied at settlement.
- **Products on the one primitive** (each maps to an example Base listed):
  - _Buy later at today's price_ (forward buy) and _lock your sale price_ (forward sell).
  - _Earnings lock_: a lock that spans an earnings date, the pool pricing the event risk.
  - _Zero-cost collar_: downside floor paid for by giving up upside above a cap (a
    structured product on the same engine).
- **The pool as a stock-risk market:** LPs underwrite locks, earn the spread and fees, and see
  exposure per ticker; per-ticker caps in RiskManager.
- **Lock positions as ERC-721** (shared upgrade 1): a secondary market for forwards.
- **Embeddable:** the Lock button widget and partner markups (FeeRouter) let any Base app
  offer stock locks; this is the "market infrastructure" angle.
- **Base-native polish:** Base Account sign-in with sponsored gas, a Builder Code on every
  transaction, a Base app mini app ("Lock NVDA for 30 days" in two taps), Basescan-verified
  contracts, a non-US notice and an eligibility check (Coinbase Verifications attestation
  where available).
- **Status (2026-12-04):** built on branch `claude/hackathon-base-stock-locks-f5e859` (PR
  #11). Base Sepolia has no B20 feeds, so the demo deploys stand-ins with the mainnet
  interfaces and mirrors the Base mainnet feeds into them. Not built yet: the Lock button
  widget, partner markups in the UI, a Coinbase Verifications check (non-US is
  self-declared plus geolocation). The MCP server and x402 quotes are built. The deploy waits
  on Base Sepolia ETH for the deployer. Reown is not needed: Base Account plus any injected
  wallet. Kit and checklist: [`docs/hackathons/base-stocks.md`](hackathons/base-stocks.md).

### Secondary track to borrow from: "Agentic Stock Finance" ($20,000)

Enter one track only (a project wins at most one), but show the agent side in the same demo:

- **Certa as the hedging tool agents call:** the MCP server, and quotes payable per call in
  USDC over x402, so an agent pays for what it uses with no account.
- **Treasury agent:** "we will buy $50,000 of NVDA in 60 days" → the agent locks forwards in
  tranches, watches the pool's quotes, and settles or rolls at maturity. Built on AgentKit.

If the agent half turns out stronger in testing, switch the primary track to Agentic; the
product does not change.

### "Meme and Community Economies" ($10,000): not entered

A weak fit for a hedging product. The one idea worth keeping for the build-in-public story:
a _group lock_, where a community pools USDC to lock one price for a group buy. No token
launch through the partner launchpads.

### Build-in-public award ($6,000, community vote)

Post the build on X through the season tagging @buildonbase: the first lock on Basescan, the
collar payoff chart, the agent hedging on its own, the mini app.

## Arbitrum: Open House Dubai online buildathon

What Arbitrum prioritises: Stylus (Rust contracts that run alongside Solidity at a fraction
of the compute cost); real-world assets and stablecoins (Arbitrum is a leading home for
tokenized treasuries and institutional DeFi, and Robinhood's tokenized-stock chain is built
on Arbitrum's stack); composability with its DeFi; Orbit app-chains; open source. The
buildathon accepts Stylus or Solidity on Arbitrum One or an Orbit chain, and existing
products. The official track list was not readable at the time of writing: map the items
below onto the tracks once the HackQuest page shows them.

**Certa on Arbitrum: open-source FX forwards for on-chain treasuries**, kept on FX (USDC
against a EUR stablecoin available on Arbitrum) so it is a distinct story from Base.

- **Stylus at the core (the strongest single signal for Arbitrum judges):**
  - A Stylus (Rust) pricing and risk library the Solidity contracts call: forward pricing
    from interest-rate parity, deposit and fee maths, and the pool's risk check (exposure and
    a simple value-at-risk across open locks), which is too expensive in Solidity.
  - A benchmark in the README: gas for the same checks in Solidity and in Stylus.
  - Published as a reusable open-source crate.
- **Composability with Arbitrum DeFi:** idle pool USDC earns through Aave on Arbitrum (the
  existing yield-source adapter); pool shares usable as collateral; lock positions as ERC-721.
- **On-chain hedging:** a venue adapter that hedges the pool's net exposure on an Arbitrum
  perpetuals market where a EUR/USD market exists, replacing the mock venue for this chain.
- **Treasury use case:** a DAO or company paying EUR costs from a USDC treasury locks the
  rate for its next 6 or 12 months of payments. The Dubai angle: a trade hub where importers
  and exporters carry exactly this exposure.
- **Open source as the headline:** a public repository with the contracts, the Stylus crate,
  the SDK and the widget (Apache-2.0), tests and CI, Arbiscan-verified deployment on Arbitrum
  Sepolia, and a short architecture write-up.
- **Orbit:** a roadmap slide only (a dedicated settlement chain later), not built.

## What the owner does (browser tasks)

Never paste a secret into a chat: keys go straight into Vercel, GitHub or the local `.env`.

**Base**

1. **Builder Code:** register the app on base.dev and create a Builder Code. Hand back: the
   code (not secret).
2. **Coinbase Developer Platform** (portal.cdp.coinbase.com): create a project; turn on the
   Base Sepolia Paymaster and put its URL straight into the Vercel project's environment as
   `CDP_PAYMASTER_URL`. Use the CDP faucet to send Base Sepolia ETH to the deployer
   `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`. Hand back: "paymaster set", "funded".
3. **Mini app manifest:** in the Base app (or Farcaster), sign the account association for
   the demo app's domain. Hand back: the signed `accountAssociation` JSON (not secret).
4. **Wallet connection:** a free Reown (WalletConnect) project. Hand back: the project ID (not
   secret).
5. **X:** post progress through the season tagging @buildonbase; record a 2-minute demo video;
   submit the official form with the X post link.

**Arbitrum**

6. **Register** on the HackQuest page for the Dubai online buildathon and join the Arbitrum
   Discord. Hand back: the exact HackQuest URL and the track list.
7. **Arbitrum Sepolia ETH** for the deployer from a faucet that needs a sign-in (Alchemy or
   QuickNode). Hand back: "funded".

**Both**

8. **Explorer API key:** one Etherscan API v2 key (covers Basescan and Arbiscan) put into the
   local `.env` as `ETHERSCAN_API_KEY`. Hand back: "key in .env".
9. **Public repository:** approve Claude creating `parry22/certa-protocol` (public, Apache-2.0)
   with the contracts, Stylus crate, SDK and widget. Hand back: "approved".
