# Roadmap additions from the competitor review

Reviewed 2026-12-02: crebitpay.com end to end (home, Hedging, Foreign Exchange, Treasury,
Market Makers, About, Book a Demo, Legal/Compliance) and docs.crebitpay.com (Introduction,
Concepts, Client Spread). Crebit sells FX hedging for stablecoin flows to businesses in LATAM,
Africa and Asia. This file records what they offer that Certa does not yet, and where each item
lands in our phases. Nothing here changes an approved decision; items marked **decision** need
your call before they are built.

## How they position and sell

| Pattern                   | What they do                                                                                            | What we took for the landing page                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Name the category plainly | Hero headline is the category ("Foreign Exchange Hedging"), the subline names who it is for             | Headline "FX hedging, settled on-chain": the category plus our one differentiator                    |
| Loss framing              | "Rates move. Protect your margin" over a fan chart of possible outcomes collapsing into one locked line | The real 12-month swing (€8,279 on $100K) framed as margin, "Rates move; a lock doesn't"             |
| Low switching cost        | "Keep your rails": sits on top of the client's bank, exchange and wallets                               | "Keep your bank, exchange and wallets" in the hero, an FAQ answer and the comparison                 |
| Anchor against the bank   | Side-by-side: seconds vs 2–5 business days, 24/7, stablecoin collateral, "from ~0.1%"                   | A "bank FX desk" comparison table, every claim one we can prove (indicative, terms after onboarding) |
| Name the painful moment   | "Pay out local currency the moment USDT lands, hold the rate through Monday's open"                     | Audience tiles name the moment for each buyer; short-dated buyers marked as planned                  |
| Show the process          | Onboard → Document (ISDA + CSA) → Hedge → Settle, each with a UI card                                   | Lifecycle is now four steps, starting with onboarding (KYB allowlist transaction as proof)           |
| Transparent cost          | One upfront fee, no spread in the rate, volume rebates, full cost before commit                         | "How is a lock priced?" answer: every component stored with the quote                                |
| Sales-led CTA             | "Book a Demo" first everywhere; the demo form qualifies interest, currencies and monthly volume         | "Book a demo" is the primary action; the closing form asks what to lock and monthly volume           |
| Credibility               | Investors, FinCEN MSB registration, partner licences in the footer, counsel per market                  | Not copied: we have none yet. Placeholders stay marked "before launch"                               |

Where we are already stronger, and say so on the page:

- **Collateral.** Crebit takes collateral on a title-transfer basis; its compliance page says the
  client is exposed to Crebit's credit risk, potentially as an unsecured creditor. Certa holds each
  deposit per lock in an on-chain escrow that no role can withdraw.
- **Proof.** Every Certa step has a public transaction hash on Arc.
- **Euro corridor.** Their live hedging pairs are BRL and NGN. USDC/EURC is ours.

## Gaps, and where they go

| #   | Capability they offer                                                                                                                                        | Where it lands                                     | Notes                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Any-date maturity, not fixed 7/30/60                                                                                                                         | **Phase 2**                                        | Contracts already accept any maturity within min/max tenor; the pricing formula takes any t. UI can still suggest 7/30/60         |
| 2   | Volume tiers and automatic rebates                                                                                                                           | **Phase 2** (config), **Phase 9** (reporting)      | **Decision:** tier thresholds and rebate sizes                                                                                    |
| 3   | Strike modes: market forward (default), today's spot, custom target strike to match an invoice                                                               | **Phase 2** stretch / **Phase 4**                  | A custom strike is an off-market forward, priced as an upfront premium. **Decision**                                              |
| 4   | Settlement preview (what would be paid at a given rate)                                                                                                      | **Phase 4**                                        | Read-only endpoint over the same settlement maths                                                                                 |
| 5   | Idempotency keys, inbound and outbound webhooks, OpenAPI spec, samples in cURL, JS, Python and Go                                                            | **Phase 4–5**                                      | Already in the brief's spirit; now explicit acceptance criteria                                                                   |
| 6   | Organisations and members; a platform admin acting for a member                                                                                              | **Phase 4** (API), **Phase 9** (partner dashboard) |                                                                                                                                   |
| 7   | Client spread: the platform adds its own markup per quote and earns it on funding                                                                            | **Phase 4 + 9**                                    | **Approved 2026-12-02:** Crebit's model, 0–5% per quote, paid at lock creation. Pricing in Phase 2, contract v1.1, API in Phase 4 |
| 8   | KYB via API, so platforms onboard their own customers                                                                                                        | **Phase 9 / 11**                                   | Behind the KYB adapter from Phase 0                                                                                               |
| 9   | Exposure map: what you hold, what you owe, and when                                                                                                          | **Phase 7** (Runway Lock)                          | The first screen of the app                                                                                                       |
| 10  | Hedge a whole schedule (payroll months, loan repayments) in one action                                                                                       | **Phase 7**                                        | Batch of locks, one per date                                                                                                      |
| 11  | Adjust anytime: amend, partial close, roll forward                                                                                                           | **Phase 7** + contract v1.1                        | Cancel exists; partial close and roll need contract work                                                                          |
| 12  | Margin calls on long tenors (variation margin)                                                                                                               | **v2 phase** (risk + contract)                     | Moved from Phase 3 (2026-12-03): deposits stay fixed at creation; needed for tenors over 365 days (#16)                           |
| 13  | Book-a-demo flow with scheduling; indicative pricing page; compliance page (how funds are held, counterparty risk, your obligations); licences in the footer | **Phase 6** (site) and **Phase 11** (legal)        | Demo form and qualification already on the landing page (email until a CRM exists)                                                |
| 14  | Hedging documentation: ISDA 2002 + CSA, or a simpler hedging services agreement                                                                              | **Phase 11**                                       | With counsel and the licensed partner                                                                                             |
| 15  | Weekend and intraday locks, 1 hour to 72 hours, for OTC desks, ramps and liquidity providers                                                                 | **v2 phase**                                       | **Approved 2026-12-02.** Pricing supports it in Phase 2; `minTenor` → 1 hour; needs a 24/7 hedge venue (Phase 3)                  |
| 16  | Tenors up to 720 days                                                                                                                                        | **v2 phase**                                       | maxTenor is 365 days today; long tenors need margin calls (#12)                                                                   |
| 17  | Non-deliverable forwards: settle only the difference in USDC                                                                                                 | **v2 phase**                                       | New settlement mode; two-way payment needs collateral top-ups                                                                     |
| 18  | Option-style locks (keep the upside, pay a premium) and lock windows (execute any time in a window)                                                          | **v2 phase**                                       | The brief lists options as a v1 non-goal                                                                                          |
| 19  | More corridors (BRL, MXN, JPY and others) and USDT settlement                                                                                                | **v2 phase**                                       | Depends on stablecoins and hedge venues on Arc. **Decision:** which corridors first                                               |
| 20  | Payouts to other chains                                                                                                                                      | **v2 phase**                                       | Circle CCTP / Gateway, already named in the brief                                                                                 |
| 21  | Spot conversion and payouts ("send money abroad")                                                                                                            | **v2 phase**                                       | Through Circle StableFX                                                                                                           |
| 22  | Hedged yield for treasuries (earn in one currency, report in another)                                                                                        | **v3**                                             | Builds on the pool and the hedger                                                                                                 |
| 23  | Market-maker RFQ for hedge liquidity                                                                                                                         | **v2 phase** (RFQ adapter), perps not planned      | Moved from Phase 3 (2026-12-03): Phase 3 hedges on mock venues; an RFQ adapter is a real venue adapter, built with the venue      |
| 24  | Language switcher                                                                                                                                            | **Phase 6**                                        | EN first                                                                                                                          |

## Venues on Arc (researched 2026-12-02)

Arc mainnet (chain 5042) has been live since 2026-09-16. Sources are linked; anything not
confirmed from an official source is marked **unconfirmed**. Addresses were copied from official
docs, never guessed.

### Hedging and FX liquidity

| Venue                                                                                                   | Status on Arc                                                                               | Pairs                                                         | 24/7?                                                                          | Access                                                                                        | Use for Certa                                                                                   |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Circle StableFX](https://developers.circle.com/stablefx.md) (RFQ, settles atomically in FxEscrow)      | Testnet since Nov 2025; mainnet since 2026-09                                               | 16 currencies on mainnet; testnet docs show USDC/EURC         | **Yes**                                                                        | KYB, API key through Circle; makers quote through Talos (not named publicly); 10 USDC minimum | **Primary weekend and intraday venue.** Settlement windows of 30 min, 1 h or 1 day; no forwards |
| [edgeX](https://edgex-1.gitbook.io/edgeX-documentation/trading/forex-perpetual-contracts.md) (perp DEX) | Day-one mainnet partner                                                                     | FX on Arc: **USD/JPY only**                                   | Platform yes, but FX perps are **reduce-only Fri 17:00 to Sun 17:00 New York** | Subject to jurisdiction                                                                       | Not usable for EUR yet; never for opening weekend hedges                                        |
| [Hibachi](https://www.arc.io/blog/how-hibachi-is-bringing-fx-price-discovery-to-arc) (order book)       | **Announced only** (2026-07-29); today deposits on Base and Arbitrum                        | EUR/USD, GBP/USD, AUD/USD perps off Arc                       | **No** (24/5)                                                                  | KYC planned                                                                                   | Weekday EUR/USD perp hedge once it is on Arc                                                    |
| [Aave V4 Forex spoke](https://governance.aave.com/t/arfc-deploy-aave-v4-on-arc/25170) (lending)         | Mainnet 2026-09-16                                                                          | Supply USDC or EURC, borrow the other (90% collateral factor) | Yes                                                                            | Permissionless                                                                                | Synthetic forward (supply USDC, borrow EURC); floating carry; EURC caps around 9M               |
| [Uniswap v4](https://www.arc.io/blog/how-uniswap-brings-deep-liquidity-for-apps-on-arc)                 | Live at mainnet launch                                                                      | USDC/EURC pools, thin (unverified figures)                    | Yes                                                                            | Permissionless                                                                                | Small top-ups only                                                                              |
| Curve, App Kit Swap                                                                                     | Curve **unconfirmed**; [App Kit Swap](https://docs.arc.io/build/stablecoin-fx.md) docs live | USDC/EURC and others                                          | Yes                                                                            | Permissionless / API key                                                                      | Small-ticket routing                                                                            |
| B2C2, Cumberland, Keyrock, Auros, Extended                                                              | On [Arc's ecosystem page](https://www.arc.io/ecosystem); Arc FX products **unconfirmed**    | —                                                             | —                                                                              | Institutional                                                                                 | Ask about forwards/NDFs settled on Arc for 7–720 day tenors                                     |

**What this means for the approved weekend and intraday locks:** no Arc venue offers 24/7
EUR/USD _forwards_. Short locks (1–72 h) are hedged by netting, a pre-funded EURC/USDC
inventory rebalanced through StableFX at any hour (rolling daily windows for 72 h), and the Aave
Forex spoke as a backstop. Long locks (7–720 days) need an off-Arc institutional forward with
settlement on Arc, the Aave synthetic, or a weekday perp roll once an EUR pair lists on Arc.

### Stablecoins on Arc mainnet

USDC `0x3600…0000`, EURC `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1`, plus AUDD, AUDF, BRLA,
CADD, QCAD, CHFAU, EURAU, SEKAU, GBPA, JPYC, KRW1, MXNB, TRYB and ZARU (addresses in
[StableFX supported currencies](https://developers.circle.com/stablefx/references/supported-currencies.md)).
USYC `0x8a5D989Bbb96929F689B0200f435f53dA42bF490`. Announced, no address yet: wARS, wBRL, wCLP,
wCOP, wMXN, wPEN, JPYSC. Testnet addresses beyond USDC, EURC and USYC: unconfirmed.

### Oracles

| Provider                                                                                   | On Arc                                                                | EUR/USD                                                                    | Weekends                         |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------- |
| [Chainlink Data Feeds](https://dev.chain.link/changelog/data-feeds-expands-to-arc-mainnet) | Mainnet since 2026-09-09                                              | EUR/USD and EURC/USD used by Aave on Arc; **addresses to confirm**         | Usually FX market hours: confirm |
| [Pyth](https://docs.pyth.network/price-feeds/core/contract-addresses/evm)                  | Core `0x8250f4aF4B972684F7b336503E2D6dFeDeB1487a` (mainnet)           | Pull feeds; 24/7 EUR/USD index launched 2026-06-18, on Arc **unconfirmed** | Index is 24/7                    |
| Stork, RedStone, Chronicle                                                                 | Listed in [Arc oracle docs](https://docs.arc.io/arc/tools/oracles.md) | **Unconfirmed**                                                            | —                                |

The weekend mark for intraday locks needs a 24/7 source: the Pyth EUR/USD index if it is on
Arc, or our own mark from StableFX reference quotes.

### Yield, cross-chain, wallets

- **Idle pool USDC:** [USYC](https://developers.circle.com/tokenized/usyc/overview.md) (non-US
  only, allowlisted), Morpho vaults, Aave V4 (USDC around 4.1% at slope 1), App Kit Earn (mainnet
  to confirm), BUIDL (Arc address unconfirmed).
- **Cross-chain:** CCTP V2 (domain 26) and Circle Gateway (USDC, EURC) live on both networks.
- **Wallets:** Circle Wallets support `ARC` and `ARC-TESTNET`. StableFX needs single-owner wallets
  that sign EIP-712 and support Permit2.

### Open questions per venue

- **StableFX:** fees, maker list, weekend depth for USDC/EURC, any tenor beyond one day, our
  risk-buffer rate as taker, KYB timeline, whether Certa can quote as a maker.
- **edgeX / Hibachi:** EUR pair and Arc launch dates; weekend rules; KYB; fees.
- **Chainlink / Pyth:** EUR/USD feed addresses on Arc, heartbeat and weekend behaviour.
- **Aave:** current Forex-spoke caps and rates; oracle behaviour on weekends.
- **USYC:** weekend redemption limits; onboarding for our entity.
- **Market makers:** forwards or NDFs for 7–720 days settled on Arc.
