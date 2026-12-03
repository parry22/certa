# Phase 5 plan: developer experience

Proposed 2026-12-03. Approved 2026-12-03 as recommended, except X1: the sandbox runs on the
VPS we already have (Alpha VPS), deployed with Coolify, with no new paid services. Nothing is
bought or published without a further go.

**Goal (brief):** a developer goes from landing on the docs to a settled test lock in under 10
minutes, without talking to us.

**Acceptance (brief):**

1. A new tester follows the Quickstart and settles a sandbox lock in under 10 minutes (timed,
   with someone who has not seen the code).
2. Every code sample in the docs runs in CI against the sandbox.
3. The widget renders correctly in light and dark host themes and passes an accessibility
   check.
4. SDKs published to npm and PyPI under a 0.x version.

**Roadmap items folded in:** #5 code samples (curl, TypeScript and Python; Go is left out, see
X12), #13 the docs side of the compliance and pricing pages (links only; the legal text is
Phase 11).

## Where we start

| Already there (Phase 4, PR #7)                                                                          | Missing                                                                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `/v1` with an OpenAPI 3.1 spec, contract tests, idempotency, webhooks, events                           | A docs site, an API reference with "Try it", an errors page, guides                                       |
| Magic-link sign-in, organisations, `sk_test_` keys                                                      | A one-page self-serve signup that ends with a key on screen                                               |
| Managed sandbox wallets (`execution: managed`), so the whole flow runs without a wallet                 | Test USDC and EURC for those wallets: today a person funds each one by hand                               |
| Mock KYB (5-minute default; `CERTA_MOCK_KYB_DELAY_SECONDS`)                                             | An instant sandbox path                                                                                   |
| A curl quote-to-settle script; locks need at least 1 hour to mature (contract `minTenor`)               | Time travel: on Arc testnet nobody can move `block.timestamp`, and LockManager fixes maturity at creation |
| Mock price feeds locally; testnet stand-in feeds pushed by ADMIN                                        | Scenario triggers (rate move, default, quote expiry) scoped to one organisation                           |
| `apps/docs`: a Next.js skeleton (someone else is editing `apps/*` now)                                  | SDKs, the Lock button widget, sample apps                                                                 |
| Everything runs on a laptop                                                                             | A hosted sandbox a tester can reach: no deploy config exists                                              |
| LockManager refuses a quote whose rate is more than `maxQuoteDeviationBps` from the on-chain oracle mid | (A constraint: a "rate move" cannot change the rate of new quotes, only the marks of open locks; see X8)  |

## Decisions needed before building

| #   | Question                                  | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X1  | Where the sandbox runs                    | **Approved: the existing Alpha VPS, deployed with Coolify** (API, indexer, keeper, Postgres and Redis as containers; the docs site too). No new paid services. A tester reaches it at a public URL; DNS and the Coolify project are set up by a person                                                                                                                                                                                                                                                                                   |
| X2  | Where the docs site lives                 | **`apps/docs`**, the existing Next.js skeleton, once whoever is editing `apps/*` agrees, so it shares `@certa/ui`. If that area must stay untouched, a new `sites/docs` with the same stack. Your call: it is someone else's area                                                                                                                                                                                                                                                                                                        |
| X3  | Docs domain and product name              | **`docs.certa.xyz`, read from config** (`CERTA_DOCS_URL`, already used in error links), so a rename is one setting. A person sets up DNS                                                                                                                                                                                                                                                                                                                                                                                                 |
| X4  | API reference with "Try it"               | **Scalar's open-source API reference (MIT)** rendering `packages/api-spec/openapi.yaml`. The reader's sandbox key stays in their browser tab and is sent only to the sandbox API; the sandbox API allows the docs origin (CORS). Free                                                                                                                                                                                                                                                                                                    |
| X5  | Self-serve signup                         | **One docs page, "Get a sandbox key":** email → magic link → organisation and an `sk_test_` key on screen, using the Phase 4 endpoints. No KYB for the partner. Sandbox customers' KYB decides in about 5 seconds (mock delay 5 s in sandbox), then the keeper's `setKyb`. At most 5 signups an hour per IP                                                                                                                                                                                                                              |
| X6  | Faucet (testnet funds)                    | **`POST /v1/sandbox/faucet`** sends **25 USDC and 25 EURC** (lowered on 2026-12-03 to 15 USDC, EURC only on request, 300 USDC a day in all) of Arc testnet tokens to one of the organisation's wallets (managed or registered), **once per organisation per 24 hours**, from a FAUCET wallet. TREASURY keeps it and the testnet pool topped up from the Circle faucet (a person: CAPTCHA). The Quickstart locks **$10**, so the pool needs at least about $500 for a few testers at once (P14 again). Needs your approval of the amounts |
| X7  | Time travel (**lifecycle, contract**)     | **A sandbox-only `SandboxLockManager`** that inherits LockManager and adds `advanceMaturity(lockId, newMaturity)`: TIME_TRAVEL role, only moves maturity earlier, and the constructor reverts on Arc mainnet's chain id. It gets **its own deployment on Arc testnet** (own pool, escrow and settlement), so the v1.2 testnet deployment keeps the production bytecode. `POST /v1/sandbox/locks/{id}/advance` with `to: maturity` or `to: grace_end`; the keeper and indexer do the rest. Needs your approval                            |
| X8  | Scenario triggers                         | Per organisation, sandbox only. **Rate move:** `POST /v1/sandbox/scenarios` shifts the market by ±bps for that organisation's **marks** (settlement preview, cancel price, mark-to-market and `deposit.low`) for up to an hour. New quotes keep the real rate, as the contract refuses rates off the oracle. **Default:** advance to `grace_end` with no delivery approved; the keeper defaults (automatic on testnet, P8). **Quote expiry:** `POST /v1/sandbox/quotes/{id}/expire` makes the API treat the quote as expired             |
| X9  | How the browser widget authenticates      | **Customer tokens:** the partner's server calls `POST /v1/customer-tokens` for one customer and gets a `ct_test_…` token valid 15 minutes, limited to quoting and locking for that customer. The widget sends it from the browser; each organisation lists its allowed origins (CORS). An `sk_` key never reaches a browser                                                                                                                                                                                                              |
| X10 | Widget build                              | **A web component, `<certa-lock-button>`** (shadow DOM; themed through CSS variables) with a thin React wrapper; no wallet library inside. In sandbox it locks with managed execution. In live mode it hands the transactions to the host's `onTransactions` callback, which signs with the host's own wallet. Target under 15 KB gzipped, hard limit 30 KB, checked in CI; accessibility checked with axe-core in light and dark host themes (Playwright, free)                                                                         |
| X11 | Terms link and counterparty in the widget | **Both come from config.** Until Phase 11: counterparty "Certa (testnet)" and a terms link to a docs page titled "Sandbox: no legal terms yet". Writing real terms is yours (legal text)                                                                                                                                                                                                                                                                                                                                                 |
| X12 | SDKs                                      | **TypeScript `@certa/sdk`:** a small typed client over the generated spec types. It handles idempotency keys automatically, retries 429 and 5xx (honouring `Retry-After`; a POST retries only with its original key), verifies webhook signatures and iterates pages. **Python `certa`:** generated with `openapi-python-client` (MIT), then polished to the same features, on `httpx`. Python tooling with `uv` in CI. Samples in curl, TypeScript and Python; Go waits                                                                 |
| X13 | Publishing (**public**)                   | **`@certa/sdk` and `@certa/widget` on npm, `certa` on PyPI, at 0.1.0**, from CI with tokens you add as secrets. Today both npm names are free, but whether the `@certa` scope is ours could not be checked; PyPI `certa` is free. You create or own the accounts and the scope; nothing is published without your go. Fallback names: `@certa-fx/*` and `certa-sdk`                                                                                                                                                                      |
| X14 | "Every sample runs in CI"                 | **Every sample is a file** (`docs/samples/…`) that the docs page includes verbatim, and CI runs each one on every PR against a sandbox-mode stack it starts (Postgres, Redis, an Arc testnet fork, API, indexer, keeper, the sandbox contracts). Once X1 exists, a nightly job runs them against the hosted sandbox too, with a sandbox key in CI secrets                                                                                                                                                                                |
| X15 | Sample apps                               | **`examples/invoicing` and `examples/payroll-planner`**, each under 300 lines, MIT, using the SDK and widget. They become public when the repository or a mirror does: your call                                                                                                                                                                                                                                                                                                                                                         |
| X16 | Changelog and status page                 | **Changelog:** a docs page built from a `CHANGELOG.md`. **Status:** Upptime (open source; GitHub Actions and Pages, free), which needs a public repository, or the free tier of a hosted status page. Your call                                                                                                                                                                                                                                                                                                                          |
| X17 | "Listen for `lock.settled`" in 10 minutes | **The Quickstart waits for the event with `GET /v1/events?type=lock.settled`** (the SDK's `events.waitFor`): it works with no public URL. The "Handle webhooks safely" guide sets up a real receiver, a tunnel and signature checks                                                                                                                                                                                                                                                                                                      |

## What gets built

Each step is one or more small commits, tests first for anything touching money, risk or
contracts. Work branches from `phase-4` (PR #7) as `phase-5`.

1. **Sandbox foundations.**
   - `SandboxLockManager` and a sandbox deployment script, with Foundry tests: only moves
     maturity earlier, only the TIME_TRAVEL role, refuses mainnet, settle and default work
     after an advance (X7).
   - Spec and API: `/v1/sandbox/locks/{id}/advance`, `/v1/sandbox/scenarios`,
     `/v1/sandbox/quotes/{id}/expire`, `/v1/sandbox/faucet` (422 `NOT_AVAILABLE_IN_MODE` outside the sandbox; decided 2026-12-03), customer
     tokens and allowed origins (X9), the instant sandbox KYB path (X5). Contract tests extend
     to every new operation.
   - The per-organisation rate move in the marks (X8), tests first.
2. **TypeScript SDK** (`packages/sdk`): client, idempotency, retries, pagination, webhook
   verification, `events.waitFor`. Tests against the API harness.
3. **Python SDK** (`sdks/python`): generated, polished, tested with `pytest` against the same
   local stack.
4. **Widget** (`packages/widget`): the web component and React wrapper; size budget,
   Playwright light and dark screenshots and axe-core checks in CI.
5. **Docs site** (X2): home with three cards, Quickstart (tabs for curl, TypeScript and
   Python), Concepts (lock, deposits, tenors, cancellations, defaults, settlement, limits,
   sandbox vs live; one diagram each), the four guides, the API reference (X4), the errors page
   generated from the spec's error codes, the changelog and footer links.
6. **Samples in CI** (X14): the sample runner and the sandbox-mode stack in a CI job.
7. **Sample apps** (X15).
8. **Acceptance.**
   - The hosted sandbox (if X1 is approved) and the nightly sample run.
   - A timed run of the Quickstart by someone who has not seen the code (you arrange the
     tester).
   - Publishing 0.1.0 (after your go, X13).

## Out of scope

Partner dashboard (Phase 9; the signup page is the only UI for keys); admin console (Phase 10);
legal terms (Phase 11); Go samples; live keys and mainnet; the marketing site (Phase 6).

## Risks

- **A contract change, even sandbox-only.** `SandboxLockManager` lives in its own deployment
  and refuses mainnet, but a mistake could still leak into a production build. It stays in its
  own file and deployment script, and CI checks that the production deploy script never
  references it.
- **The faucet and the pool run on testnet funds that a person tops up** (CAPTCHA). A busy
  week can drain them; the faucet refuses cleanly with a "faucet empty" error, and an alert
  fires below a floor.
- **A customer token in a browser** is a credential. It is short-lived, limited to one
  customer, and refused from origins the organisation has not listed.
- **The 10-minute target depends on testnet RPC speed** (200–500 ms per chain read from here)
  and on the hosted sandbox. The Quickstart is timed on the hosted sandbox, not on a laptop.
- **`apps/*` is someone else's area today.** X2 decides where the docs site goes before
  any of it is built.
