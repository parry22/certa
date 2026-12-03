# Phase 4 plan: core backend and public API

Proposed 2026-12-03. **Decisions P1 to P14 approved as recommended the same day.** For P14 the
acceptance uses $1 locks unless TREASURY tops the testnet pool up from the Circle faucet (a
person does that: the faucet has a CAPTCHA).

**Goal (brief):** one versioned REST API that our own apps and outside platforms both use,
with webhooks, idempotency and separate sandbox and live modes.

**Acceptance (brief):**

1. OpenAPI spec published and every endpoint matches it (contract tests generated from the
   spec).
2. The same quote-to-settle flow works from curl in sandbox mode end to end.
3. Replaying a POST with the same idempotency key never creates a second lock.
4. Webhooks arrive signed, retry on failure and can be replayed.
5. Load test: 50 quotes per second sustained with p95 under 500 ms.

**Roadmap items folded in:** #4 settlement preview, #5 idempotency, webhooks and OpenAPI
(samples are Phase 5), #6 organisations and members (API side), #7 client spread (approved
2026-12-02, 0–5% per quote; the API side).

## Where we start

| Already there                                                                                                                        | Missing                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `services/pricing`: `POST /quotes`, `GET /quotes/:id`, signed EIP-712 quotes, API keys as SHA-256 hashes, Redis rate limiter, limits | `/v1`, OpenAPI, error shape, pagination, idempotency, scopes, sandbox/live keys                                         |
| `services/api`: health and the reconciliation review routes                                                                          | Partners, members, sessions, customers, KYB, webhooks, events                                                           |
| Indexer mirrors every contract into `chain_event` and `lock`                                                                         | A link from a lock to its partner and customer; a public event log                                                      |
| Contracts: `createLock` (anyone may submit; pulls from the customer), `cancelLock` (customer, signed cancel quote), `settle`         | A cancel-quote engine (the contract takes a signed `CancelQuote`; nothing prices or signs one yet)                      |
| `services/keeper`: skeleton only                                                                                                     | Maturity reminders, settlement at maturity, defaults after grace                                                        |
| Mock KYB, screening and email adapters                                                                                               | Setting KYB on-chain when a customer passes (LockManager `setKyb`, COMPLIANCE role)                                     |
| Arc testnet v1.2, all verified                                                                                                       | Testnet liquidity: the pool holds about $2.50, so locks over roughly $15 hit the utilisation cap. TREASURY must fund it |

## Decisions needed before building

| #   | Question                                     | Recommendation                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Where `/v1` lives                            | **`services/api` serves all of `/v1`.** The quote engine moves from `services/pricing` into a package (`@certa/quoting`) that the API imports, so a quote is one process hop. `services/pricing` keeps parameter changes and becomes internal; its public `/quotes` routes are retired once `/v1/quotes` matches them                                                                              |
| P2  | Sandbox and live                             | **One environment per mode.** `local`, `sandbox` and `staging` issue only `sk_test_` keys on Arc testnet; `production` issues only `sk_live_` and stays locked with mainnet. A key whose prefix does not match the environment is refused. Every row still carries `mode`, as a second check                                                                                                       |
| P3  | How `POST /v1/locks` reaches the chain       | **Two execution modes.** `unsigned` (default, any environment): the API returns the `approve` and `createLock` transactions for the customer's wallet and tracks them through the indexer. `managed` (sandbox only): a testnet wallet per customer that the API holds, encrypted at rest, so the whole flow runs from curl. Circle Wallets is a real adapter and waits for your approval           |
| P4  | Session auth for our own apps                | **Email magic links** (the existing email adapter; mock locally), sessions in Postgres behind an httpOnly cookie. Organisations with members and roles: owner, admin, developer, viewer. A platform admin acts for a member with a `Certa-On-Behalf-Of` header, always audited. No paid auth service                                                                                               |
| P5  | Customers and KYB                            | **Mock KYB and screening** behind the existing interfaces. When a customer passes, a COMPLIANCE key calls `setKyb` for their wallet addresses, and `customer.kyb_updated` fires. The API refuses a lock for a customer who has not passed, before the chain would. Real KYB and screening adapters wait for your approval (brief)                                                                  |
| P6  | Early cancellation price (lifecycle and fee) | **Cost = max(0, the pool's loss on unwinding at today's forward) + the hedge cost of the unwind**, from the same model and parameters as a quote. Signed `CancelQuote` valid 30 seconds. The deposit pays first; the contract pulls any excess from the customer. Never negative (audit assumption 7). Needs your approval                                                                         |
| P7  | `deposit.low` webhook                        | Deposits are fixed (variation margin is v2), so this is a warning only: **fire when the lock's mark-to-market against the customer passes 80% of the deposit, re-arm below 60%**. Needs your approval of the thresholds                                                                                                                                                                            |
| P8  | Settlement and defaults at maturity          | **Keeper settles at maturity** when the customer has approved and holds enough (simulated first), sends `lock.maturing` 3 days and 1 day before, and retries during the 48-hour grace. **After grace it defaults automatically on testnet only**; in production a person confirms each default. Needs your approval (lifecycle)                                                                    |
| P9  | Webhooks                                     | **Stripe-style signing:** `Certa-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`, 5-minute tolerance, a secret per endpoint with rotation. Events are written to an outbox in the same transaction as the change. Retries back off from 1 minute up to 24 hours. Replay by event or by delivery. Outbound calls refuse private, loopback and link-local addresses (checked after DNS lookup) |
| P10 | OpenAPI as the source of truth               | **A hand-written `openapi.yaml` (3.1)** in `packages/api-spec`. The server validates requests against it; TypeScript types are generated from it (`openapi-typescript`). Contract tests are generated per operation: a happy path, an auth failure and a validation failure, each response checked against the spec. All free tools                                                                |
| P11 | Per-key rate limits                          | **100 requests per second per key, bursts to 200**, on the existing Redis limiter, with `429` and `Retry-After`. Comfortably above the 50 quotes per second target. Needs your approval (limit)                                                                                                                                                                                                    |
| P12 | Strike modes (roadmap #3)                    | **Market forward only in Phase 4.** A custom strike is an off-market forward priced as an upfront premium: a pricing change for its own decision. The settlement preview (#4) ships: a read-only endpoint over the settlement maths                                                                                                                                                                |
| P13 | Client spread (#7)                           | Already approved. **A default markup per partner (0–500 bps) with a per-quote override inside the cap**; the payout address is set on FeeRouter by ADMIN. Confirm the mechanism                                                                                                                                                                                                                    |
| P14 | Testnet liquidity for the acceptance         | **TREASURY tops the testnet pool up from the Circle faucet** so the curl flow can lock a few dollars, or the acceptance uses $1 locks. Your call: it is testnet funds only                                                                                                                                                                                                                         |

## What gets built

Each step is one or more small commits, tests first for anything touching money or risk.

1. **Spec and foundations.**
   - `packages/api-spec/openapi.yaml`: every Phase 4 endpoint, schemas, error codes, examples.
     Generated types.
   - API conventions in one Fastify plugin:
     - `/v1` prefix and a request ID on every response.
     - Error shape `{ code, message, field, docs_url }`.
     - Amounts as strings in minor units; ISO 8601 UTC timestamps.
     - Cursor pagination (`limit`, `starting_after`).
   - Request validation from the spec; a response check in tests.
2. **Data model** (migrations, with the `certa_app` grants for each new table):
   - `organisation`, `member`, `user`, `session`.
   - `api_key`: hash, prefix, mode, scopes, last used, revoked.
   - `customer`: partner, external reference, wallet addresses, KYB status, mode.
   - `kyb_case`.
   - `webhook_endpoint`, `webhook_delivery`.
   - `event`: an append-only outbox and public log.
   - `idempotency_key`: key, API key, request hash, stored response, expiry.
   - `quote` and `lock` gain partner and customer links.
3. **Auth.**
   - API keys `sk_test_` / `sk_live_` (P2), hashed at rest, shown once.
   - Scopes `read`, `quote`, `lock` and `admin`, checked per route.
   - Session auth and on-behalf-of (P4).
   - Every write goes to `audit_log`.
4. **Idempotency.**
   - `Idempotency-Key` is required on every POST.
   - The same key and body returns the stored response; the same key with a different body
     returns `422`.
   - A request still running returns `409`.
   - Keys are kept 24 hours.
   - Tested with concurrent replays, so two creates never run.
5. **Quotes, rates, limits, preview.**
   - `POST /v1/quotes` and `GET /v1/quotes/{id}`, on the moved engine (P1), with the partner
     markup (P13).
   - `GET /v1/rates`: indicative, unsigned, no commitment.
   - `GET /v1/limits`: per customer and per partner, from RiskManager and the mirror.
   - Settlement preview.
6. **Customers and KYB.** `POST /v1/customers` and `POST /v1/customers/{id}/kyb`, mock
   adapters, on-chain `setKyb` on approval, `customer.kyb_updated` (P5).
7. **Locks.**
   - `POST /v1/locks`: accept a quote. Unsigned or managed execution (P3). Idempotent. The lock
     row is linked once the indexer sees `LockCreated`.
   - `GET /v1/locks` (filters: status, customer, maturity range) and `GET /v1/locks/{id}`.
   - `POST /v1/locks/{id}/cancel`: the cancel-quote engine (P6), then execute as for create.
   - `POST /v1/locks/{id}/settle`.
8. **Keeper.**
   - `quote.expired`.
   - `lock.maturing` 3 days and 1 day before.
   - Settlement at maturity; defaults after grace (P8).
   - `deposit.low` (P7).
   - BullMQ jobs, idempotent and restart-safe.
9. **Webhooks and events.**
   - `POST /v1/webhooks` and `GET /v1/events`.
   - Outbox and delivery worker, signing, retries, replay, SSRF guard (P9).
   - The eight brief events: `quote.expired`, `lock.created`, `lock.maturing`, `lock.settled`,
     `lock.cancelled`, `lock.defaulted`, `deposit.low` and `customer.kyb_updated`.
10. **Acceptance.**
    - Contract tests generated from the spec (criterion 1).
    - A curl script for quote → lock → settle in sandbox, run on the local chain and on Arc
      testnet (criterion 2).
    - Idempotency replay tests (criterion 3).
    - Webhook tests against a local receiver that fails, then succeeds, then is replayed
      (criterion 4).
    - An `autocannon` load test of `POST /v1/quotes`: 50 per second for 5 minutes, p95 under
      500 ms, on the local stack (criterion 5).

## Out of scope

Docs site, SDKs, the Lock button widget, faucet, time travel and scenario triggers (Phase 5);
partner dashboard (Phase 9); admin console (Phase 10); real venue, KYB, screening and Circle
Wallets adapters (each needs approval); custom strikes (P12); mainnet and `sk_live_` keys in use.

## Risks

- **Managed sandbox wallets hold private keys.** They are testnet only and refused in
  production, with an encryption key from the environment. Still a custody surface, so they are
  kept in their own module with their own tests.
- **Outbound webhooks call partner URLs:** SSRF and slow receivers. The guard (P9), a 10-second
  timeout and a cap on concurrent deliveries per endpoint handle it.
- **Load target with signing and a database insert per quote:** the quote path today signs and
  stores in one request. If p95 misses, reads of feeds and parameters are cached for at most a
  second (inside the 60-second staleness limit). No change to pricing.
- **Testnet pool size (P14)** limits the end-to-end lock size.
