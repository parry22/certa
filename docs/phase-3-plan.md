# Phase 3 plan: hedging and risk engine

Proposed 2026-12-02; decisions D1 to D8 approved as recommended the same day.

**Status (2026-12-02):** built and approved, including charging funding only as a cost.
Contract v1.2 (HedgeVault and the review items) is built and on Arc testnet. Choices made
while building are in [decisions.md](decisions.md) ("Engine choices made while building",
"Built in Phase 3" and "Contracts v1.2").

**Goal (brief):** every new lock is offset within seconds, only net exposure is hedged, margin
never runs dry, and the system stops itself before a loss gets large.

**The constraint that shapes it:** no venue on Arc offers EUR/USD forwards or perps today
([roadmap.md](roadmap.md), venue research). edgeX lists USD/JPY only; Hibachi is announced, not
live on Arc; StableFX is spot RFQ with 30 min to 1 day windows. The brief says real venue adapters
wait for confirmed access and your approval. So Phase 3 builds the whole engine against mock
venues that behave like real ones, and every acceptance test runs on them. A real adapter is a
separate, approved step.

## Decisions needed before building

| #   | Question                                                      | Recommendation                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Which venues in Phase 3                                       | **Two mock venues** (so the router's best-price and split logic is tested), no real adapter. Next real adapter, once you confirm access: **StableFX** as an inventory rebalancer (24/7, USDC/EURC live on testnet), then a perp venue when one lists EUR/USD on Arc                                                       |
| D2  | Where venue margin comes from                                 | The brief says "from the pool's liquid reserve", but no contract can move pool USDC out today. **Testnet: a TREASURY-funded hedge wallet.** Mainnet: a contract v1.2 `HedgeVault` that a HEDGER role can draw from the pool into, capped per day and in total, with every move an event. Needs your approval (money flow) |
| D3  | Thresholds                                                    | **Keep the brief's defaults:** rebalance when the gap is over $5K; margin 25–40% of hedge size; hard breach at $25K unhedged for 2 min, margin under 15%, both feeds stale, venue unreachable 60 s, daily loss over 1% of the pool                                                                                        |
| D4  | Soft breach "widens quote buffers": by how much, for how long | **k × 2** (0.1 → 0.2) while any soft breach is open, written as a normal versioned params change by actor `risk-monitor` with the breach as the reason. Reverts automatically 15 minutes after the last soft breach clears                                                                                                |
| D5  | Alerts and paging                                             | **Email + Slack incoming webhook** in Phase 3 (no paid service). Hard breaches @-mention an on-call user group. PagerDuty or Opsgenie later, if you approve the cost                                                                                                                                                      |
| D6  | Hedge P&L per lock                                            | Hedges are netted, so one position covers many locks. **Allocate each day's hedge result, funding and venue fees across open locks pro rata to notional × time open that day**                                                                                                                                            |
| D7  | Contract v1.2                                                 | Bundle the four review items in [decisions.md](decisions.md) ("Needs a decision") with D2's `HedgeVault` into one redeploy, after the mock engine works. Or skip v1.2 in Phase 3 and keep testnet on v1.1                                                                                                                 |
| D8  | Who can unpause                                               | Unchanged: the risk monitor can pause, only ADMIN unpauses (on-chain rule). A reconciliation mismatch pauses too                                                                                                                                                                                                          |

## What gets built

Order matters: each step is one or more small commits with tests first.

1. **Event mirror (a minimal indexer).** The hedger listens for lock events "from the indexer",
   which the brief places in Phase 4. Phase 3 builds only what the hedger needs: `services/indexer`
   follows LockManager, Settlement and RiskManager logs from a stored block cursor, with a
   confirmation depth from config, and writes `chain_event` (append-only) and a `lock` mirror. It
   enqueues one BullMQ job per event. Phase 4 adds the rest (deposits, pool, API reads).
2. **Venue interface v2 and realistic mocks.** Extend `FxVenue` with `getOrder` (fills, average
   price, fees), `getFundingPayments(since)` and `ping`. `MockVenue` gets limit orders with a
   slippage cap, partial fills against a scripted order book, per-trade fees, funding accrual,
   margin and liquidation price, latency, and outages from the scenario DSL
   (`"venue down at minute 3 for 60 seconds"` already parses; the DSL gains a venue name). A second mock with a
   different book and fee tests the router.
3. **Venue router.** Picks the venue with the best all-in price for the size (fee plus walked-book
   slippage) and splits across venues when that is cheaper or one lacks depth. Skips a venue that
   fails `ping` or is in an outage.
4. **Hedger (`services/hedger`).**
   - Target hedge per pair = −(net exposure), from the `lock` mirror. RiskManager's on-chain
     `netExposure` is the cross-check: if they differ, the hedger stops trading and raises a
     risk event.
   - Positive net exposure means customers net sell USDC, so we owe EURC at maturity and the
     hedge is long EUR.
   - When |target − current position| exceeds $5K: place limit orders at mid ± the slippage cap,
     in child orders of at most a configured size. Unfilled children are cancelled and re-priced
     after a timeout.
   - Triggered by every lock event plus a 10-second sweep, so a missed event cannot leave a gap.
     One run per pair at a time (Redis lock); every action is idempotent.
   - Records every order, fill, fee and funding payment (`hedge_order`, `hedge_fill`,
     `funding_payment`, `hedge_position` snapshots each minute).
5. **Margin manager** (inside the hedger). Keeps margin per venue between 25% and 40% of hedge
   size: tops up to the midpoint when under 25%, sweeps the excess back when over 40%. A failed
   top-up raises a soft breach at once and a hard one at 15%. Testnet source per D2.
6. **Risk monitor (`services/risk`), every 10 seconds.**
   - Measures unhedged exposure per pair, margin level, feed health (same 60 s and 0.15% rules
     as pricing), venue reachability, pool utilisation and the day's P&L.
   - Soft breach: open a `risk_event`, alert email and Slack, and widen buffers (D4).
   - Hard breach: call `RiskManager.pause()` with a RISK-role key, page on-call (D5), keep
     hedging and settling.
   - Each breach has a duration rule ("for 2 minutes"), so one bad tick does not pause.
     Breaches close themselves when the metric recovers; a pause stays until ADMIN unpauses.
   - Pricing reads the venue's funding rate (replacing the configured 0, as decided in Phase 2).
7. **P&L ledger.** `ledger_entry` (append-only), one row per lock per day per type: fee, hedge
   result, funding, venue fees and yield (0 until the pool earns), plus a net view. Hedge
   results are marked to market daily and allocated per D6. Phase 8 and the pool share price
   read from it.
8. **Reconciliation (daily job, plus on demand).** It compares three sources:
   - Chain: every lock's status and amounts, RiskManager exposure, pool reserved assets.
   - Database: the `lock` mirror.
   - Venue: positions against `hedge_position`.

   Any mismatch writes a `reconciliation_run` with its differences, opens a hard risk event and
   pauses new locks. Until the admin console (Phase 10), a mismatch is reviewed and closed through
   an admin-token endpoint that requires a reason and writes the audit log.

9. **Contract v1.2** (only if D7 is approved): review fixes plus `HedgeVault`. Tests, 100%
   coverage, testnet redeploy and an end-to-end lock, as in Phases 1 and 2.

## How each acceptance criterion is proven

| Criterion (brief)                                                                                    | Test                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1,000 random locks over a simulated month keep unhedged exposure under the threshold 99% of the time | A deterministic simulation (seeded) drives the indexer queue, hedger, router and both mock venues on `SimClock`. Random sides, sizes up to the per-lock limit, tenors from 1 hour to 60 days, plus settlements and cancels. Samples unhedged exposure every second and asserts ≥ 99% under $5K. Runs in CI |
| Scripted shocks trigger the right soft or hard breach within 30 seconds                              | One test per shock, using the scenario DSL: `USDC/EURC +4% at minute 5` (margin falls, then top-up or hard breach), `venue down at minute 3 for 120 seconds` (hard after 60 s), `feed chainlink stale` (soft) and both feeds stale (hard). Asserts severity, action and time to detection ≤ 30 s           |
| Pausing stops new locks but every existing lock still settles correctly                              | On a local Arc chain (`arc-anvil`): create locks, let the monitor pause on a shock, then settle every lock at maturity and default one. Payouts must be exact, a new `createLock` must revert `NewLocksPaused`, and the hedger must close the hedge                                                        |
| Reconciliation catches a deliberately injected mismatch                                              | Three cases: a lock row changed directly in the test database, a venue position changed in the mock, and a missing event. Each produces a mismatch, a hard risk event and a pause                                                                                                                          |

## Data model additions (Prisma)

`chain_event`, `lock`, `hedge_order`, `hedge_fill`, `hedge_position`, `funding_payment`,
`margin_transfer`, `ledger_entry`, `risk_event`, `reconciliation_run`. Money is integer minor
units, every row has `created_at` and `updated_at`, and financial tables have no hard deletes.
`chain_event`, `hedge_fill`, `ledger_entry` and `margin_transfer` are append-only by trigger.

## Config added

Hedge threshold, child order size, slippage cap, order timeout, margin floor, target and
ceiling, risk check interval, every breach threshold and duration, buffer-widening multiplier
and cool-down, alert email and Slack webhook URL (secrets in `.env` only), confirmation depth,
reconciliation time.

## Keys

The hedger and risk monitor each get their own key: RISK role for the monitor's pause, and
none for the hedger on testnet (it trades only with mock venues). They are never the deployer
key. The deployer currently holds every role on testnet; Phase 3 splits RISK onto the monitor's
key.

## Out of scope

Real venue adapters (D1), the admin console (Phase 10), the public API (Phase 4) and
investor-facing P&L screens (Phase 8). Hedging locks with tenors over 365 days, and weekend
hedging on a real 24/7 venue, belong to the v2 phase.

## Risks

- **Mock realism.** A hedger tuned on mocks can still fail on a real book. The mock book is
  scripted from the real depth and fee figures we have for StableFX and Uniswap on Arc, and the
  first real adapter gets its own testnet soak before any limit is raised.
- **Event gaps.** Arc's finality is deterministic, but RPC log queries can still miss ranges.
  The 10-second sweep plus the on-chain exposure cross-check bound how long a gap can last.
- **Pool funding of margin (D2)** is the largest change to money flows since Phase 1, which is
  why it waits for approval and lands in contract v1.2 at the earliest.
