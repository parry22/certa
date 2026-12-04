# Owner hand-off: what only you can do (updated 2026-12-05)

For you, or an AI browser acting for you. Each task says where to go, what to do, and what to
hand back to Claude. **Never paste a secret (token, private key, client secret, password) into
a chat.** Secrets go straight into the place named (GitHub, the VPS, your local `.env`). Hand
back only the non-secret values listed under "Hand back".

Repository: `github.com/parry22/certa`. The product is **WeaveOS** on `weaveos.xyz` (decision
2026-12-05, "Product name: WeaveOS"); package names, code identifiers and the repository keep
the name Certa. Nothing below spends money.

Done since the first version: D1–D8 answered (see `docs/decisions.md`, "Owner decisions after
the review"), Google client created and its secret set in Vercel, npm org `certa-fx`, `NPM_TOKEN`
set and `@certa-fx/sdk` / `@certa-fx/widget` 0.2.0 published, GitHub environment `pypi`
created, deployer funded, sandbox contracts (window locks included) deployed and funded,
`weaveos.xyz` DNS pointed at Vercel and verified.

## 1. Hosting (done)

| What                     | Where                                                         |
| ------------------------ | ------------------------------------------------------------- |
| Website                  | https://weaveos.xyz (and `www.`)                              |
| Runway (customer app)    | https://app.weaveos.xyz                                       |
| Partners                 | https://partners.weaveos.xyz                                  |
| Pool                     | https://pool.weaveos.xyz                                      |
| Docs (and `/hedge-demo`) | https://docs.weaveos.xyz                                      |
| Sandbox API              | https://sandbox-api.weaveos.xyz (VPS, behind TryPost's Caddy) |

The `*.vercel.app` and `*.sslip.io` addresses still work.

## 2. Google sign-in on the new hosts (browser task, 2 minutes)

The secret is already in Vercel; only the allowed addresses need the new hosts.

1. https://console.cloud.google.com/ → project `certa-516619` → APIs & Services →
   Credentials → OAuth 2.0 Client IDs → **Certa web**.
2. Authorised redirect URIs: keep the existing ones and add
   `https://app.weaveos.xyz/auth/google/callback` and
   `https://partners.weaveos.xyz/auth/google/callback`.
3. Authorised JavaScript origins (if shown): add `https://app.weaveos.xyz` and
   `https://partners.weaveos.xyz`. Save.
4. Optional: OAuth consent screen → App name `WeaveOS`.

**Hand back:** "Google URIs added". Claude then checks the Google button on both apps.

## 3. The one metric a person must time

"First sandbox lock from the docs in under 15 minutes": give a developer who has not seen
the project https://docs.weaveos.xyz and a stopwatch. They stop it when their first lock shows
`active`. Note the time and where they got stuck. The scripted equivalent (the TypeScript and
Python quickstarts, run from a clean signup) passes: see `docs/metrics/report.md`.

## 4. npm and PyPI

npm publishes from `release.yml` with `NPM_TOKEN` (valid to 2027-03-04). A token publish is
staged by npm: approve each new release on npmjs.com (2FA) before it shows. Provenance turns on
by itself once the repository is public. Before npm revokes such tokens in January 2027, set
npm trusted publishers so `NPM_TOKEN` can go.

PyPI is off in `release.yml` until its trusted publisher exists (repository variable
`PUBLISH_PYPI`). When convenient: sign in to PyPI, add the pending publisher (project `certa`,
owner `parry22`, repository `certa`, workflow `release.yml`, environment `pypi`), and set
`PUBLISH_PYPI` to `true`.

## 5. Optional

- Umami: change the default `admin` / `umami` password at first login and turn on two-factor.
  **Hand back:** the Umami website ID (not secret).

## 6. Later, not now

- Counsel for `/legal` and `/security` (every block is marked "Draft — for counsel") and the
  licence placeholder (Phase 11).
- Real outside users on the sandbox.
- Hedging on a real venue: edgeX runs on Arc mainnet only and Hibachi has only announced, so
  the sandbox hedges on a simulated market that follows the live EUR/USD price, and says so.
- Mainnet stays locked (`ALLOW_MAINNET`) until legal sign-off.
