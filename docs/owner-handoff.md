# Owner hand-off: what only you can do (updated 2026-12-04)

For you, or an AI browser acting for you. Each task says where to go, what to do, and what to
hand back to Claude. **Never paste a secret (token, private key, client secret, password) into
a chat.** Secrets go straight into the place named (GitHub, the VPS, your local `.env`). Hand
back only the non-secret values listed under "Hand back".

Repository: `github.com/parry22/certa`. Nothing below spends money.

Done since the first version: D1–D8 answered (see `docs/decisions.md`, "Owner decisions after
the review"), Google client created, npm org `certa-fx` and `NPM_TOKEN` set, GitHub environment
`pypi` created, deployer funded, sandbox contracts deployed and funded.

## 1. Hosting choice (answer in chat)

The VPS already serves TryPost: its Caddy container owns ports 80 and 443. Claude proposes
running the sandbox with plain `docker compose` behind that Caddy (one new site block and a
`caddy reload`, which does not interrupt TryPost), not Coolify. Answer one of:

- "Plain compose behind Caddy" (recommended), or
- "Install Coolify" (TryPost then moves behind Coolify's proxy: a short TryPost outage).

Also say which hostnames to use: `parry.work` subdomains (then add the A records below at
Namecheap) or `<name>.13.140.25.211.sslip.io` (nothing to set up).

| Record (A) at Namecheap → `13.140.25.211` | For                |
| ----------------------------------------- | ------------------ |
| `sandbox-api.parry.work`                  | Sandbox API        |
| `sandbox-docs.parry.work`                 | Docs and sign-up   |
| `certa.parry.work`                        | Website (later)    |
| `analytics.parry.work`                    | Umami (optional)   |

## 2. Testnet funds (Circle faucet, has a CAPTCHA)

At https://faucet.circle.com, network **Arc Testnet**, send USDC and EURC to the sandbox
**faucet wallet** `0x3Ed3613483bb2e45A7E7a4Ccae4A366ab508Ba9c`. It holds 30 USDC and 20 EURC now
and hands out 15 USDC per grant, so top it up a few times (20 per asset every 2 hours). The
sandbox pool `0x11A5A112EBFfa7B5A64DeF3D854eB2E71BdbbBfA` already holds 40 USDC; no action.

**Hand back:** "funded".

## 3. npm and PyPI

1. Reset the npm and PyPI passwords (vault).
2. **PyPI:** https://pypi.org → Your account → Publishing → Add a new pending publisher: project
   `certa`, owner `parry22`, repository `certa`, workflow `release.yml`, environment `pypi`.
3. When #9 is merged, say "publish 0.2.0": Claude pushes the tag `v0.2.0`.
4. **After the first publish**, on https://www.npmjs.com, for each of `@certa-fx/sdk` and
   `@certa-fx/widget`: package → Settings → Trusted publishing → GitHub Actions: user
   `parry22`, repository `certa`, workflow filename `release.yml`, environment empty. Then
   delete the `NPM_TOKEN` secret at https://github.com/parry22/certa/settings/secrets/actions
   (npm revokes bypass-2FA tokens from January 2027 anyway).

**Hand back:** "PyPI publisher added", later "trusted publishers set, NPM_TOKEN deleted".

## 4. Google sign-in

1. Put the client secret in your local `.env` as `GOOGLE_CLIENT_SECRET=` (the line is there,
   empty). It was shown on screen once to a helper; rotating it in Google Cloud Console
   (Credentials → "Certa web" → Reset secret) is cheap and recommended.
2. Once hosted URLs exist, add `https://<runway host>/auth/google/callback` and
   `https://<partners host>/auth/google/callback` as redirect URIs on "Certa web".

**Hand back:** "secret in .env".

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
