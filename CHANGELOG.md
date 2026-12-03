# Changelog

Changes to the public API, SDKs and widget. The docs site's changelog page is built from this
file: each release is a `## <version> (<YYYY-MM-DD>)` heading followed by `- ` items.

## 0.2.0 (2026-12-03)

- `POST /v1/site/interest`: public (no API key), for waitlist and demo requests from Certa's website and apps. Rate limited to 10 an hour per IP address.
- The largest single lock is now $100,000 (was $50,000). `GET /v1/limits` returns it as `perLock`.
- New guides: "Weekend and intraday locks" (1 hour to 365 days), "Lock a payment schedule" (one lock per date, idempotent retries, partial failure) and "Exit a lock early" (preview, then cancel at a signed price).

## 0.1.0 (2026-12-03)

- Public `/v1` API: quotes, locks (create, settle, cancel with preview), customers and KYB, limits, rates, webhooks and events.
- Sandbox: self-serve sign-up, a faucet for test USDC and EURC, time travel to maturity or the end of the grace period, per-organisation rate moves, and quote expiry.
- Customer tokens (`ct_test_…`) for browser use, limited to one customer and one origin.
- `@certa/sdk` for TypeScript and `certa` for Python: idempotency keys, retries, pagination, webhook signature checks.
- `@certa/widget`: the Lock button as a web component, with a React wrapper.
