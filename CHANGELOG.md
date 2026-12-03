# Changelog

Changes to the public API, SDKs and widget. The docs site's changelog page is built from this
file: each release is a `## <version> (<YYYY-MM-DD>)` heading followed by `- ` items.

## 0.2.0 (2026-12-03)

- `POST /v1/site/interest`: public (no API key), for waitlist and demo requests from Certa's website and apps. Rate limited to 10 an hour per IP address.
- The largest single lock is now $100,000 (was $50,000). `GET /v1/limits` returns it as `perLock`.
- New guides: "Weekend and intraday locks" (1 hour to 365 days), "Lock a payment schedule" (one lock per date, idempotent retries, partial failure) and "Exit a lock early" (preview, then cancel at a signed price).
- Locks take an optional `reference` (your own label, up to 100 characters); `GET /v1/locks?reference=` filters on it.
- `POST /v1/locks/{id}/cancel` takes `maxCost`: above it the call is refused with `422 PRICE_MOVED` and `detail.cost` holds the new cost.
- `POST /v1/sandbox/partner/activate` activates your payout address on the sandbox's FeeRouter, free, so markups work in the sandbox (hosted or local).
- The faucet sends 15 test USDC per grant (was 25 USDC and 25 EURC); send `eurc: true` to also get 15 test EURC. At most 300 test USDC a day across all organisations; past that `503 FAUCET_EMPTY` with `Retry-After`.
- Every `/v1/sandbox` route answers `422 NOT_AVAILABLE_IN_MODE` outside the sandbox (never 404).
- The OpenAPI spec describes every webhook event under `webhooks:`, with the `Certa-Signature` header.

## 0.1.0 (2026-12-03)

- Public `/v1` API: quotes, locks (create, settle, cancel with preview), customers and KYB, limits, rates, webhooks and events.
- Sandbox: self-serve sign-up, a faucet for test USDC and EURC, time travel to maturity or the end of the grace period, per-organisation rate moves, and quote expiry.
- Customer tokens (`ct_test_…`) for browser use, limited to one customer and one origin.
- `@certa-fx/sdk` for TypeScript and `certa` for Python: idempotency keys, retries, pagination, webhook signature checks.
- `@certa-fx/widget`: the Lock button as a web component, with a React wrapper.
