# Phase 6 plan: marketing website

Proposed 2026-12-03. **Decisions W1–W14 approved as recommended the same day.** W1 still
waits on the redesign's author agreeing to hand it over. Legal text (W11), blog posts (W12) and
FAQ answers are drafted for your approval before they go live. Nothing is bought, published or
deployed without a further go.

**Goal (brief):** a visitor understands the promise in five seconds, sees their own number in
the calculator, and picks one of three paths: start a Runway Lock, get an API key, or join the
pool waitlist.

**Acceptance (brief):**

1. Lighthouse scores above 90 on mobile for performance and accessibility.
2. The calculator shows a sensible number from the sandbox API, and a friendly fallback when
   the API is down.
3. Every CTA leads to a working next step.
4. All legal text is marked as draft until counsel replaces it.

**Brief rules that bind this phase:** never show a rate without the fee, deposit, date and
counterparty next to it; ask before writing legal or disclosure text, changing fees, or adding
a paid service; real numbers instead of stock imagery; no crypto clichés; under 1 second to
first content; works on mobile.

**Roadmap items folded in:** #13 the site side (book-a-demo with scheduling, indicative pricing
page, a "how funds are held" compliance page, licence placeholders in the footer; the legal
text stays Phase 11) and #24 the language switcher (English first).

## Where we start

| Already there                                                                                                                                                                                                                                         | Missing                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Committed** (`72a3f72`): the "dark room" landing page in `apps/web`, approved 2026-12-02 (decisions.md, "Landing page redesign"). Headline "FX hedging, settled on-chain", "Book a demo" first, a demo dialog that opens an email                   | The brief's three paths (Runway Lock, API key, pool waitlist) as the main actions                                                                                                                |
| **Uncommitted, in the working tree**: a second redesign of `apps/web` (new header and footer, `/hedging`, `/treasury`, `/pricing`, `/demo`, `/legal`, a pricing workbench, Geist type). Not by this session; 11 of its files fail `pnpm format:check` | The brief's pages: `/crypto-companies`, `/agencies`, `/platforms`, `/pool`, `/security`, a blog with two posts                                                                                   |
| ECB EUR/USD reference rates (committed snapshot, `apps/web/scripts/fetch-ecb.mjs`) for the 12-month swing                                                                                                                                             | A calculator fed by `/v1/rates`. Today the calculator uses the ECB spot and leaves out forward points. `/v1/rates` needs an API key or session, so a public page cannot call it from the browser |
| `sites/docs/signup`: sandbox sign-up that ends with a key on screen (Phase 5)                                                                                                                                                                         | Analytics and the four funnel events (calculator used, CTA clicked, sign-up started, sandbox key created)                                                                                        |
| Real testnet records (lock 1) and deployed risk limits to show as proof                                                                                                                                                                               | Somewhere to keep a pool-waitlist or demo request: today both open an email to an address that does not exist yet                                                                                |
| `@certa/ui` tokens, `productName()` from config                                                                                                                                                                                                       | Lighthouse and axe checks in CI; a hosted site (the sandbox runs on the Alpha VPS with Coolify; the site has no deploy config); a status page (X16 is still open); an i18n structure             |

### What the uncommitted redesign gets wrong today

Found while planning. These must be fixed before any of it is committed, whichever way W1 goes.

| Where                                                   | Problem                                                                                                                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/hero-section.tsx:160`                       | Says "10% deposit". The deployed deposit is 5% (`pricing.model.depositBps` 500; the contract allows 5–10%). `/pricing` says 5%: the two pages disagree                              |
| `app/pricing/page.tsx:22-26`                            | Volume tiers "Growth 0.20%", "Enterprise: custom rebate, tailored CSA". Tier thresholds and rebates are an open pricing decision (roadmap #2). Only the 0.30% fee is approved       |
| `components/pricing-workbench.tsx`, hero calculator     | Shows a rate without the counterparty, against a brief rule                                                                                                                         |
| `components/demo-form.tsx:22,35`                        | Subject hard-codes "Certa" instead of `productName()`; promises "our desk will reply within one business day", which no one has agreed to                                           |
| `lib/links.ts:9`                                        | Default contact changed from the placeholder `access@certa.example` to `treasury@certa.finance`, a real-looking domain we do not own (nothing has been bought)                      |
| `app/pricing/page.tsx:45`, `components/stats-faq.tsx:5` | "Zero spread at settlement". True for Certa's fee, but a partner's markup (0–5%, approved) is charged on top; the claim needs that caveat                                           |
| `app/legal/page.tsx`                                    | New legal wording. Brief rule: legal text needs your approval and must be marked draft (acceptance 4)                                                                               |
| `app/layout.tsx:29`, hero                               | "1 hour to 365 days" and "24/7": approved for testnet, but weekend and intraday locks need a 24/7 hedge venue before mainnet (decisions, 2026-12-02). Needs "on testnet" or similar |

## Decisions needed before building

| #   | Question                                              | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W1  | Which site do we build on                             | **The uncommitted redesign, once its author agrees and after the fixes above.** It already has most pages and a newer look. If its author has not finished, or you prefer the approved dark-room page, Phase 6 starts from the committed page instead. Your call: it is someone else's work in progress                                                                                                                        |
| W2  | Headline                                              | The brief says "Know the number."; after the competitor review you chose not to use it ("FX hedging, settled on-chain"). **Keep the competitor-review headline** and use the brief's subline under it. Your call                                                                                                                                                                                                               |
| W3  | Primary actions                                       | The brief's three paths replace "Book a demo" as the hero's actions: **"Lock your runway"**, **"Get a sandbox key"** (docs sign-up), **"Join the pool waitlist"**. "Book a demo" stays in the header and the final call to action. The Runway Lock app is Phase 7, so until it exists "Lock your runway" opens its waitlist (W8), which meets "every CTA leads to a working next step"                                         |
| W4  | Calculator data (**pricing shown to people**)         | **A server route on the site** (`/api/indicative`) calls the sandbox `/v1/rates` with a site-only `sk_test_` key kept in server env, caches 60 s per amount bucket, and returns the rate with fee, deposit, maturity and counterparty. If the API fails or is slow (1.5 s), the page shows the ECB-spot figure labelled "indicative, API unavailable, before forward points". The key never reaches the browser. No API change |
| W5  | Calculator display                                    | Inputs: amount in USDC, EUR, days ahead (1–365, suggesting 7/30/60). Output: "You'd receive €X on <date>" with fee, deposit, maturity and counterparty beside it, "indicative" in the same line, and the 12-month unhedged swing chart from ECB data (exact bigint maths, `<Money>`)                                                                                                                                           |
| W6  | Pages and routes                                      | The brief's routes: `/`, `/crypto-companies`, `/agencies`, `/platforms`, `/pool`, `/pricing`, `/security`, `/legal`, `/blog`. If W1 adopts the redesign, `/hedging` and `/treasury` become redirects to `/crypto-companies` and `/platforms`, and `/demo` stays                                                                                                                                                                |
| W7  | Pricing page (**pricing**)                            | Show only approved numbers: the 0.30% fee, the 5% deposit (5–10% range on-chain), partner markup 0–5% paid by the platform's customer, "no spread added to Certa's rate". **No volume tiers** until you decide roadmap #2                                                                                                                                                                                                      |
| W8  | Waitlists and demo requests                           | **`POST /v1/site/interest`** on our API: unauthenticated, rate limited per IP, stores `{ kind: runway \| pool \| demo, email, company, volume, locale }` in a new `site_interest` table, no email sent (no provider is bought). Read through the admin API until the admin console (Phase 10). Alternatives: a hosted form (Tally, Formspree; data leaves us) or keep email links                                              |
| W9  | Demo scheduling                                       | **A booking link from config** (`NEXT_PUBLIC_CERTA_BOOKING_URL`), shown only when set; otherwise the demo form (W8). A Cal.com free account is the likely link, but it is your account to create                                                                                                                                                                                                                               |
| W10 | Analytics (**third party**)                           | **Umami, self-hosted on the Alpha VPS with Coolify** (MIT, no cookies, no banner needed, free). Events: `calculator_used`, `cta_clicked` (with which CTA), `signup_started`, `sandbox_key_created` (the last two from `sites/docs`). Alternatives: Plausible Cloud (paid) or none                                                                                                                                              |
| W11 | Legal, security and compliance pages (**legal text**) | **Structure only, every block marked "Draft: for counsel to complete"**: terms, risk disclosure, privacy, counterparty, licences (placeholder), audits (placeholder). Facts we can prove are stated plainly (escrow per lock, no role can withdraw it, testnet only, risk limits from config). Any sentence beyond those facts waits for your wording. The uncommitted `/legal` text is treated as a draft for you to approve  |
| W12 | Blog                                                  | **MDX in `apps/web`**, two posts drafted by me from decisions.md for you to edit: "Why stablecoin businesses need FX certainty" and "How Certa hedges your lock". Published only after you approve the text                                                                                                                                                                                                                    |
| W13 | Language switcher                                     | **English only, built ready for more:** strings in one message file per locale, `lang` set per page, the switcher hidden until a second locale exists. Which second language, and who translates, is your call later                                                                                                                                                                                                           |
| W14 | Hosting, domain and status (**public**)               | **The Alpha VPS with Coolify**, beside the sandbox, as a Next.js standalone container. Domain: none is bought; the site reads its own URL from config. Status link: hidden until X16 is decided (Upptime needs a public repository)                                                                                                                                                                                            |

## What gets built

Small commits, tests first for the calculator maths and the interest endpoint. Work branches
from `phase-5` as `phase-6`.

0. **Before Phase 6 (done in this pass, uncommitted).** The bug fixes from the Phase 1–5 review
   listed in decisions.md, "Gaps closed before Phase 6". The items listed there under "Still
   open" are proposed for this phase's first commits or a later one, as marked.
1. **Baseline (W1).** Commit the chosen site with the fixes in "What the uncommitted redesign
   gets wrong today"; `format:check` green.
2. **Structure (W6, W13).** Routes, shared header and footer (docs, status when set, legal,
   contact, licence placeholder), message files, `lang` per page, redirects.
3. **Calculator (W4, W5).** The `/api/indicative` route with timeout and fallback, unit tests
   for the fallback and for the shown fields; the swing chart; the "indicative" label.
4. **Home page in the brief's order:** hero (W2, W3), calculator, the problem in one line with
   a real figure, Quote → Lock → Receive, three audience cards, developers (snippet from
   `docs/samples`, "Sandbox key in 30 seconds"), trust (Arc, USDC/EURC, escrow, Arc venues as
   "designed to work with", licensed partner and audits as placeholders, risk limits from
   config), FAQ (the brief's five questions, answers drafted from decisions.md for you to
   approve), final CTA, footer.
5. **Other pages:** the three audience pages (Runway Lock screens drawn from real testnet
   records, as the landing page does, labelled), `/pool` with risk limits and the waitlist,
   `/pricing` (W7), `/security` and `/legal` (W11), `/blog` (W12).
6. **CTAs (W3, W8, W9).** The interest endpoint in `services/api` (spec, migration with
   `certa_app` grants, rate limit, contract tests), the three forms, the booking link.
7. **Analytics (W10).** Umami container in the Coolify project; the four events, sent only
   when `NEXT_PUBLIC_UMAMI_*` is set.
8. **Speed and accessibility.** Lighthouse CI (`@lhci/cli`, Apache-2.0) on a production
   build, mobile preset, every route asserted at ≥ 0.90 for performance and accessibility;
   axe-core on every route; a CTA crawler that follows every button and link and fails on a
   404 or a dead form. All in CI.
9. **Deploy (W14).** Coolify config and README section, like `deploy/` for the sandbox.
10. **Acceptance.** Lighthouse and CTA reports from CI, the calculator with the sandbox up and
    down, screenshots on mobile and desktop, and the list of draft text awaiting counsel.

## Out of scope

The Runway Lock app (Phase 7; waitlist until then), the Pool app (Phase 8), the partner
dashboard (Phase 9), final legal text, licences and audits (Phase 11), any paid service or
domain, translations beyond English.

## Risks

- **Two people on one app.** `apps/web` has uncommitted work by someone else. W1 settles who
  owns it before anything is built; building on top of a moving tree would lose work.
- **Claims on a public page.** A wrong number on the site (the 10% deposit, unapproved tiers)
  is a promise. Every figure comes from config or a cited record, and a test fails when the
  page's fee or deposit differs from `@certa/config`.
- **The calculator depends on the sandbox.** The sandbox runs on mock prices (approved for
  sandbox only). The page says "indicative" and falls back cleanly; the site key is
  sandbox-only and rate limited like any key.
- **Lighthouse on mobile.** The current pages use large photographs and an animated hero;
  meeting 90 may mean smaller images or less motion.
- **An open form is a spam target.** The interest endpoint is rate limited per IP (behind the
  proxy, with `API_TRUST_PROXY` set) and stores nothing but what is asked.
