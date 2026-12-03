# Owner hand-off: what only you can do (2026-12-04)

For you, or an AI browser acting for you. Each task says where to go, what to do, and what to
hand back to Claude. **Never paste a secret (token, private key, client secret, password) into
a chat.** Secrets go straight into the place named (GitHub, Coolify, your local `.env`). Hand
back only the non-secret values listed under "Hand back".

Repository: `github.com/parry22/certa`. Nothing below spends money.

## 1. Decisions (answer in chat, no browser needed)

| #   | Question                                                                                                                                                                                                                      | Claude's recommendation                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| D1  | Commit and push this review's fixes to `phase-6` (PR #9), so its CI goes green?                                                                                                                                               | Yes                                                      |
| D2  | Merge the stacked PRs in order: #6 (Phase 3), then #7, #8, #9. Merge them yourself, or let Claude do it once each is green?                                                                                                   | You merge, in that order                                 |
| D3  | Home page: keep the adopted redesign's hero ("Get Started", "Indicative pricing", 3 tenors), or build the plan's version (three paths: Lock your runway, Get a sandbox key, Join the pool waitlist; 1–365 days; swing chart)? | Plan's three paths in the hero; keep the redesign's look |
| D4  | Website claims the Phase 6 plan flagged: add "on testnet" to "24/7" and "1 hour to 365 days", and "partner markup may apply" to "zero spread"? You confirmed these claims are yours; this only adds the caveats.              | Add both caveats                                         |
| D5  | Release version: CHANGELOG says 0.2.0, so every package is now 0.2.0 and the first tag is `v0.2.0`. Or fold everything into a single 0.1.0?                                                                                   | Keep 0.2.0                                               |
| D6  | Deploy the sandbox contracts to Arc testnet (test gas only) with the deployer key already in your `.env`?                                                                                                                     | Yes, once task 4 is done                                 |
| D7  | Approve the two blog drafts in `apps/web/content/blog` (or send edits)                                                                                                                                                        | Your text call                                           |
| D8  | Status page (X16): Upptime needs a public repository. Make a small public status repo, or skip the status link for now?                                                                                                       | Skip for now                                             |

## 2. Google sign-in (Google Cloud Console)

1. Go to https://console.cloud.google.com/ → create or pick a project (e.g. "Certa").
2. APIs & Services → OAuth consent screen: type **External**, app name = the product name,
   support email = yours, scopes: `openid`, `email`, `profile` only. Leave it in **Testing** and
   add your own Google address as a test user.
3. APIs & Services → Credentials → Create credentials → OAuth client ID → **Web application**.
   Authorised redirect URIs:
   - `http://localhost:3001/auth/google/callback` (Runway, local)
   - `http://localhost:3003/auth/google/callback` (Partners, local)
   - later, the same path on the hosted Runway and Partners domains once they exist.
4. Put the **client secret** only in your local `.env` as `GOOGLE_CLIENT_SECRET=` (and later in
   Coolify). Do not paste it in chat.

**Hand back:** the client ID (ends in `.apps.googleusercontent.com`; it is not secret).

## 3. Publishing the SDKs and widget (npm, PyPI, GitHub)

1. **npm scope.** Sign in at https://www.npmjs.com. Check whether an organisation named
   `certa` exists and is yours (https://www.npmjs.com/org/certa). If it is not yours and cannot
   be created, say so: Claude renames the packages to `@certa-fx/*`.
2. **npm token.** npmjs.com → Access Tokens → Generate New Token → **Granular**, packages and
   scopes: read and write for `@certa` (or `@certa-fx`), expiry 90 days.
3. **GitHub secret.** https://github.com/parry22/certa/settings/secrets/actions → New
   repository secret → name `NPM_TOKEN`, value = the token.
4. **GitHub environment.** https://github.com/parry22/certa/settings/environments → New
   environment named `pypi` (no secrets needed). Optional: require your approval.
5. **PyPI trusted publisher.** Sign in at https://pypi.org → Your account → Publishing → Add a
   new pending publisher: PyPI project name `certa`, owner `parry22`, repository `certa`,
   workflow `release.yml`, environment `pypi`. If `certa` is taken on PyPI, say so (fallback
   name `certa-sdk`).
6. Do **not** push a tag yet. After D1 and D2, tell Claude "publish 0.2.0" and it pushes
   `v0.2.0`, or push it yourself.

**Hand back:** "npm scope is ours: yes/no", "PyPI publisher added: yes/no", "NPM_TOKEN set".

## 4. Testnet funds (Circle faucet, has a CAPTCHA)

Claude cannot solve CAPTCHAs. At https://faucet.circle.com, network **Arc Testnet**:

- USDC and EURC to the **deployer address** (Claude gives it to you; it is in your `.env` as a
  key, so ask Claude for the address, never the key). Repeat until it holds about 100 USDC.
- After the sandbox deploy (D6): USDC and EURC to the **faucet wallet** address Claude gives
  you. The sandbox hands out 15 USDC per grant and at most 300 a day.

**Hand back:** "funded" and the tx links the faucet shows.

## 5. Hosted sandbox on the Alpha VPS (Coolify)

Follow `deploy/README.md` → "Hosted sandbox". In short:

1. Coolify → New resource → Docker Compose → this repository, compose file
   `deploy/compose.sandbox.yml`.
2. Domains: `api` → e.g. `sandbox-api.<your domain>`; `docs` → e.g. `docs.<your domain>`.
   No domain is bought yet: use the VPS's Coolify-generated domains for now if you prefer.
3. Environment variables: the table in `deploy/README.md`. The private keys (PRICER, KEEPER,
   COMPLIANCE, FEEDER, TIME_TRAVEL, FAUCET, RISK, SANDBOX_PARTNER_ADMIN) must be fresh
   testnet-only keys. Ask Claude to generate them into a local, git-ignored file you then copy
   into Coolify, and to grant their roles on the sandbox contracts after the deploy.
4. Optional but recommended: `ADMIN_API_TOKEN` (`openssl rand -hex 32`), `GOOGLE_CLIENT_IDS`
   (from task 2), `SLACK_WEBHOOK_URL` (a Slack incoming webhook, for risk pages).
5. First deploy, then the one `psql` step in the README, then redeploy.

**Hand back:** the public API and docs URLs, and "deployed".

## 6. Website and analytics (Coolify)

1. **Website:** `deploy/README.md` → "Website". Compose file `deploy/compose.site.yml`.
   `CERTA_SITE_API_KEY` = a sandbox `sk_test_` key you create on the hosted docs' "Get a sandbox
   key" page (type it into Coolify, not chat).
2. **Analytics (optional):** `deploy/README.md` → "Analytics (Umami)". Change Umami's default
   `admin` / `umami` password at first login and turn on two-factor.
3. **Booking link (optional):** a free Cal.com account → a 30-minute event → set its URL as
   `NEXT_PUBLIC_CERTA_BOOKING_URL` on the website resource.

**Hand back:** the site URL, the Umami website ID (not secret), the booking URL.

## 7. Later, not now

- Counsel for `/legal` and `/security` (every block is marked "Draft — for counsel") and the
  licence placeholder (Phase 11).
- A domain (nothing bought).
- Mainnet stays locked (`ALLOW_MAINNET`) until legal sign-off.
