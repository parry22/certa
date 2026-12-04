# Owner hand-off: what only you can do (updated 2026-12-04)

For you, or an AI browser acting for you. Each task says where to go, what to do, and what to
hand back to Claude. **Never paste a secret (token, private key, client secret, password) into
a chat.** Secrets go straight into the place named (GitHub, the VPS, your local `.env`). Hand
back only the non-secret values listed under "Hand back".

Repository: `github.com/parry22/certa`. Nothing below spends money.

Done since the first version: D1–D8 answered (see `docs/decisions.md`, "Owner decisions after
the review"), Google client created, npm org `certa-fx` and `NPM_TOKEN` set, GitHub environment
`pypi` created, deployer funded, sandbox contracts deployed and funded.

## 1. Hosting (done)

Sandbox API and docs on the VPS behind TryPost's Caddy; website, Runway, Partners and Pool on
Vercel. URLs in `docs/decisions.md`, "Hosting the apps on Vercel".

## 2. Testnet funds (done)

No more faucet requests: the sandbox faucet hands out 5 USDC a grant, at most 50 a day.

## 3. npm and PyPI

No password reset is needed now. npm publishes with the `NPM_TOKEN` secret already in GitHub
(valid to 2027-03-04). PyPI is switched off in `release.yml` until its trusted publisher exists
(repository variable `PUBLISH_PYPI`), so the `v0.2.0` release ships the npm packages only.
Later, when convenient: sign in to PyPI (that needs the password), add the pending publisher
(project `certa`, owner `parry22`, repository `certa`, workflow `release.yml`, environment
`pypi`), set `PUBLISH_PYPI` to `true`, and set npm trusted publishers so `NPM_TOKEN` can go
before npm revokes such tokens in January 2027.

## 4. Google sign-in (browser task)

1. https://console.cloud.google.com/ → project `certa-516619` → APIs & Services →
   Credentials → OAuth 2.0 Client IDs → **Certa web**.
2. Click **Reset secret** (the old one was seen on screen once). Copy the new secret.
3. Authorised redirect URIs: keep the two localhost ones and add
   `https://certa-runway.vercel.app/auth/google/callback` and
   `https://certa-partners.vercel.app/auth/google/callback`. Save.
4. Authorised JavaScript origins (if the page shows them): add
   `https://certa-runway.vercel.app` and `https://certa-partners.vercel.app`.
5. OAuth consent screen → Audience / Test users: confirm your Google address is a test user
   (the app stays in Testing).
6. Put the secret in two places, never in a chat:
   - https://vercel.com/parry22s-projects/certa-runway/settings/environment-variables and
     https://vercel.com/parry22s-projects/certa-partners/settings/environment-variables:
     add `GOOGLE_CLIENT_SECRET` (Sensitive, Production and Preview) = the secret, and
     `GOOGLE_CLIENT_ID` = `640992079691-paqt84rja4cve3v63oqce3ldelnin300.apps.googleusercontent.com`.
   - Your local `.env`: `GOOGLE_CLIENT_SECRET=` the secret.

**Hand back:** "Google secret set in Vercel and .env". Claude then redeploys both apps and
checks the Google button.

## 5. After the sandbox is hosted

1. On the hosted docs' "Get a sandbox key" page, create an `sk_test_` key for the website and
   put it on the VPS as `CERTA_SITE_API_KEY` (Claude tells you the file; never in chat).
2. Umami (optional): change the default `admin` / `umami` password at first login and turn on
   two-factor. **Hand back:** the Umami website ID (not secret).

## 6. Later, not now

- Counsel for `/legal` and `/security` (every block is marked "Draft — for counsel") and the
  licence placeholder (Phase 11).
- A domain of its own (nothing bought).
- Mainnet stays locked (`ALLOW_MAINNET`) until legal sign-off.
