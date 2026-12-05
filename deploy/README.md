# Hosted sandbox: Alpha VPS with Coolify

Decision X1: the sandbox runs on the existing Alpha VPS, deployed with Coolify. No new paid
service. Everything here is free software; the only running cost is the VPS you already have.

## What runs

`compose.sandbox.yml` builds every service from `deploy/Dockerfile` (one target each):

| Service    | Port | Public | What it does                                         |
| ---------- | ---- | ------ | ---------------------------------------------------- |
| `api`      | 4000 | yes    | The `/v1` API in sandbox mode                        |
| `docs`     | 3010 | yes    | The docs site (`sites/docs`), static pages           |
| `indexer`  |      | no     | Mirrors the sandbox contracts into Postgres          |
| `keeper`   |      | no     | KYB, settlement, defaults, expiries, webhooks        |
| `hedger`   |      | no     | Drains the hedging queue (mock venue in the sandbox) |
| `risk`     |      | no     | Risk monitor                                         |
| `migrate`  |      | no     | Applies database migrations, then exits              |
| `postgres` |      | no     | This deployment's own database                       |
| `redis`    |      | no     | This deployment's own queues                         |

**One database and one Redis per deployment.** Lock ids restart at 1 in every LockManager, and
the mirror, ledger and hedging key locks by chain and id. The indexer refuses to start on a
database that already mirrors another LockManager's locks.

## Steps (a person does these)

1. **Contracts.** Set `SANDBOX_PARTNER_ADMIN` to the address of
   `SANDBOX_PARTNER_ADMIN_PRIVATE_KEY`, so markups work with no manual step (for an existing
   deployment, run `script/GrantSandboxPartnerAdmin.s.sol` with arc-forge instead). Deploy the
   sandbox contracts to Arc testnet once:
   `pnpm --filter @certa/contracts deploy:sandbox:testnet`, then `node scripts/sync-deployments.mjs`
   and commit `packages/config`'s deployments file. Note the deploy block for
   `INDEXER_START_BLOCK`. Fund the pool, and the faucet wallet with testnet USDC and EURC from
   Circle's faucet (it has a CAPTCHA).
2. **Coolify.** New resource, "Docker Compose", from this repository; compose file
   `deploy/compose.sandbox.yml`. Give `api` and `docs` their domains (for example
   `sandbox-api.<domain>` and `docs.<domain>`); Coolify adds TLS.
3. **Environment variables** in the Coolify resource (secrets stay there, never in git):

   | Variable                                                            | Value                                                                                                                  |
   | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
   | `POSTGRES_PASSWORD`                                                 | `openssl rand -hex 24` (database owner, migrations only)                                                               |
   | `APP_DB_USER`, `APP_DB_PASSWORD`                                    | the services' login (step 4)                                                                                           |
   | `CERTA_RPC_URL`                                                     | Arc testnet RPC                                                                                                        |
   | `CERTA_RPC_FALLBACK_URLS`                                           | Optional: other Arc testnet RPCs for reads, comma-separated, tried in order when the first rate-limits                 |
   | `CERTA_API_URL`, `CERTA_DOCS_URL`                                   | the public URLs from step 2                                                                                            |
   | `CERTA_ENCRYPTION_KEY`                                              | `openssl rand -hex 32` (managed wallets, webhook secrets)                                                              |
   | `PRICER_PRIVATE_KEY`                                                | the quote signer (PRICER role on the sandbox LockManager)                                                              |
   | `KEEPER_PRIVATE_KEY`                                                | KEEPER role                                                                                                            |
   | `COMPLIANCE_PRIVATE_KEY`                                            | COMPLIANCE role (`setKyb`)                                                                                             |
   | `FEEDER_PRIVATE_KEY`                                                | FEEDER role on both stand-in price feeds                                                                               |
   | `SANDBOX_TIME_TRAVEL_PRIVATE_KEY`                                   | TIME_TRAVEL role on the sandbox LockManager                                                                            |
   | `FAUCET_PRIVATE_KEY`                                                | the faucet wallet                                                                                                      |
   | `SANDBOX_PARTNER_ADMIN_PRIVATE_KEY`                                 | FeeRouter admin on the sandbox contracts only (markups)                                                                |
   | `SANDBOX_FAUCET_{USDC,EURC,DAILY_USDC}_MINOR`                       | faucet amounts (optional); defaults 15 USDC, 15 EURC, 300 USDC a day                                                   |
   | `SANDBOX_FAUCET_LOW_USDC_MINOR` (optional)                          | alert below this faucet wallet balance; default 20 USDC (`20000000`), `0` = off                                        |
   | `SANDBOX_FAUCET_LOW_EURC_MINOR` (optional)                          | alert below this faucet wallet balance; default 10 EURC (`10000000`), `0` = off                                        |
   | `RISK_PRIVATE_KEY`                                                  | RISK role on the sandbox RiskManager (hedger's risk loop)                                                              |
   | `INDEXER_START_BLOCK`                                               | the sandbox deploy block                                                                                               |
   | `API_TRUST_PROXY` (optional)                                        | proxy IPs or CIDRs (comma list) trusted for the client IP                                                              |
   | `ADMIN_API_TOKEN` (optional)                                        | `openssl rand -hex 32`: the operator routes and Admin app                                                              |
   | `SANDBOX_OPS_TOKEN` (optional)                                      | `openssl rand -hex 32`: moves the hedge demo's simulated market (`POST /v1/sandbox/market`) and nothing else           |
   | `CERTA_ADAPTER_PRICE_FEED`, `CERTA_ADAPTER_FX_VENUE` (optional)     | `mock` (default) or `sim`, both together: the hedge demo's simulated market following the live EUR/USD price           |
   | `CERTA_SIM_POLL_SECONDS` (optional)                                 | sim: how often the live EUR/USD price is fetched, 30–3600 s; default 60                                                |
   | `CERTA_SIM_FIXED_EURUSD` (optional)                                 | sim: a fixed EUR/USD instead of the live price, e.g. `1.08`                                                            |
   | `CERTA_SIM_VENUE_FEE_BPS`, `CERTA_SIM_VENUE_FUNDING_BPS` (optional) | sim: the venue's fee per fill and annual funding, bps; defaults 2 and the SOFR − €STR gap (−158.5)                     |
   | `HEDGE_MIN_NOTIONAL_MINOR` (optional)                               | hedge exposure gaps above this, USDC minor units; default the approved $5K. `100000` for the hedge demo's 1 USDC locks |
   | `GOOGLE_CLIENT_IDS` (optional)                                      | Google OAuth client id(s) of Runway and Partners                                                                       |
   | `SLACK_WEBHOOK_URL` (optional)                                      | Slack incoming webhook for risk pages (hedger) and faucet low-balance alerts (api, once per asset every 6 hours)       |
   | `SLACK_ONCALL_GROUP` (optional)                                     | Slack user-group id to mention on a hard breach                                                                        |

   Use testnet-only keys, each holding only what its job needs. Never reuse a key that has
   held real funds.

4. **First run.** Deploy once so `migrate` creates the schema and the `certa_app` role, then
   create the services' login and redeploy:

   ```bash
   psql "postgresql://certa:$POSTGRES_PASSWORD@<postgres>/certa" -v login=certa_svc \
     -v password="$APP_DB_PASSWORD" -f packages/db/scripts/app-login.sql
   ```

5. **Check.** `GET https://<api>/health` answers `ok`; the docs' "Get a sandbox key" works;
   run the Quickstart against the hosted API.

## Plain compose behind an existing Caddy (the Alpha VPS today)

The Alpha VPS's ports 80 and 443 belong to TryPost's Caddy (`trypost-caddy`, from
`/opt/trypost`), so the sandbox runs with plain `docker compose` behind it instead of Coolify
(owner decision 2026-12-04). `compose.sandbox.vps.yml` puts `api` and `docs` on Caddy's network
(`EDGE_NETWORK=trypost_default`) as `certa-sandbox-api` and `certa-sandbox-docs`; nothing else
is exposed and nothing listens on the host.

| Path                     | What                                                             |
| ------------------------ | ---------------------------------------------------------------- |
| `/opt/certa/src`         | The repository at the deployed commit (copied, no git)           |
| `/opt/certa/sandbox.env` | Every variable in step 3's table, plus `EDGE_NETWORK` (mode 600) |
| `/opt/trypost/Caddyfile` | Two site blocks at the end, one per public host                  |

Hosts: `sandbox-api.weaveos.xyz` and `docs.weaveos.xyz` (DNS A records to the VPS at
13.140.25.211; Caddy gets the certificates). To move to other hosts, change
`CERTA_API_URL` and `CERTA_DOCS_URL`, the two site blocks, and rebuild `docs` (the API URL is
built into its pages).

**Never build on the VPS.** Its 8 GB are shared with TryPost and another service, and the
image build ran it out of memory and stalled TryPost for about 20 minutes (2026-12-04). Build
the images on another machine for `linux/amd64`, named as compose expects
(`certa-sandbox-<service>`), and load them over SSH. The docs image takes the public API URL
as a build argument:

```bash
for t in api indexer keeper hedger risk migrate; do
  docker build --platform linux/amd64 -f deploy/Dockerfile --target $t -t certa-sandbox-$t .
done
docker build --platform linux/amd64 -f deploy/Dockerfile --target docs -t certa-sandbox-docs \
  --build-arg NEXT_PUBLIC_CERTA_SANDBOX_API_URL=https://sandbox-api.weaveos.xyz .
docker save $(docker images --format '{{.Repository}}' | grep '^certa-sandbox-') |
  gzip | ssh root@13.140.25.211 'gunzip | docker load'
```

On the VPS (the compose files need the source copy only for the compose files and the SQL):

```bash
cd /opt/certa/src
dc() { docker compose -p certa-sandbox -f deploy/compose.sandbox.yml \
  -f deploy/compose.sandbox.vps.yml --env-file /opt/certa/sandbox.env "$@"; }
dc up -d --no-build           # first run: migrate creates the schema and certa_app
```

The services' login (step 4), once, through stdin so the password never shows in a process
list, then start again so the services connect with it:

```bash
set -a; . /opt/certa/sandbox.env; set +a
{ printf '\\set login %s\n\\set password %s\n' "$APP_DB_USER" "$APP_DB_PASSWORD"
  cat packages/db/scripts/app-login.sql; } |
  dc exec -T postgres psql -v ON_ERROR_STOP=1 -U certa -d certa
dc up -d --no-build
```

**Caddy.** Append the site blocks to `/opt/trypost/Caddyfile` without replacing the file (it is
bind-mounted by inode: write with `cat >>`, never `sed -i`), check, then reload. A reload keeps
TryPost serving, and Caddy keeps the old config if the new one is invalid:

```caddyfile
sandbox-api.weaveos.xyz {
	reverse_proxy certa-sandbox-api:4000
}
docs.weaveos.xyz {
	reverse_proxy certa-sandbox-docs:3010
}
```

```bash
docker exec trypost-caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec -w /etc/caddy trypost-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

`API_TRUST_PROXY=172.18.0.0/16` (the `trypost_default` subnet) so rate limits count visitors,
not Caddy. Updating: build and load new images, copy the new source to `/opt/certa/src`, then
`dc up -d --no-build`. Each service has a memory and CPU cap (`compose.sandbox.vps.yml`).

## Prices

The sandbox quotes on mock prices: the real price-feed adapter is not written yet, and test
tokens carry no value (decision 2026-12-03 in docs/decisions.md). The API and pricing service
allow mock prices only with `CERTA_ENV=sandbox`, `CERTA_DEPLOYMENT=sandbox` and Arc testnet.
The keeper pushes the same price to the on-chain stand-in feeds every minute when they are
20 minutes old or 5 bps off, so LockManager's oracle check passes. If the keeper stops for
over an hour, the feeds go stale and new locks fail with `StalePrice` until it is back.

DeployCerta grants FEEDER to the deployer. Grant it to a separate feeder key on both feeds
(`grantRole(FEEDER, feeder)` as the admin) rather than putting the deployer key on the VPS.

## Website

Decision W14: the marketing website (`apps/web`) runs on the same Alpha VPS with Coolify, as
Next's standalone server in its own container. No domain is bought; the site reads its own URL
from config. The status link stays hidden until X16 is decided.

1. **Coolify.** New resource, "Docker Compose", from this repository; compose file
   `deploy/compose.site.yml` (one service, `web`, Dockerfile target `web`). Give `web` a domain
   on port 3000; Coolify adds TLS.
2. **A site key.** Create a sandbox account for the site on the docs' "Get a sandbox key" and
   keep its `sk_test_` key for `CERTA_SITE_API_KEY`. Sandbox only, never a live key: the
   calculator calls `/v1/rates` with it from the server, and it never reaches the browser.
3. **Environment variables** in that resource. `NEXT_PUBLIC_*` values are inlined into the
   pages when the image is built, so change them and redeploy (rebuild) together:

   | Variable                         | When        | Value                                                            |
   | -------------------------------- | ----------- | ---------------------------------------------------------------- |
   | `CERTA_API_URL`                  | run         | the sandbox API URL (calculator and forms, server to server)     |
   | `CERTA_SITE_API_KEY`             | run         | the site's `sk_test_` key (step 2); empty shows the ECB fallback |
   | `CERTA_PRODUCT_NAME`             | build + run | optional; default `WeaveOS`                                      |
   | `NEXT_PUBLIC_CERTA_WEB_URL`      | build       | the site's own URL from step 1 (sitemap)                         |
   | `NEXT_PUBLIC_CERTA_RUNWAY_URL`   | build       | the Runway Lock app's URL                                        |
   | `NEXT_PUBLIC_CERTA_POOL_URL`     | build       | the Pool app's URL                                               |
   | `NEXT_PUBLIC_CERTA_PARTNERS_URL` | build       | the Partners dashboard's URL                                     |
   | `NEXT_PUBLIC_CERTA_DOCS_URL`     | build       | the docs site's URL (sandbox sign-up)                            |
   | `NEXT_PUBLIC_CERTA_BOOKING_URL`  | build       | optional: the demo booking link (W9); unset shows only the form  |
   | `NEXT_PUBLIC_UMAMI_SRC`          | build       | optional: see "Analytics (Umami)" below                          |
   | `NEXT_PUBLIC_UMAMI_WEBSITE_ID`   | build       | optional: see "Analytics (Umami)" below                          |

   The five app and docs URLs are required: unset, a link would fall back to a localhost
   development port. The waitlist and demo forms post to the API's `/v1/site/interest`, which
   rate-limits by visitor address: add the site container's address to the API's
   `API_TRUST_PROXY` so it believes the site's `X-Forwarded-For` (the site itself needs no
   `API_TRUST_PROXY`).

4. **Check.** Every page loads; the home page calculator shows a figure labelled "indicative"
   (or the labelled ECB fallback if the key is unset); "Book a demo" records a request that
   shows in the admin console. Locally: `docker build -f deploy/Dockerfile --target web .`

## Analytics (Umami)

Decision W10: self-hosted [Umami](https://umami.is) (MIT) for the website and the docs. No
cookies and no consent banner; the script honours Do Not Track. Without the variables below,
neither site loads a script and every event call does nothing.

1. **Coolify.** New resource, "Docker Compose", from this repository; compose file
   `deploy/compose.analytics.yml` (Umami 3.5.1 and its own Postgres). Give `umami` a domain,
   for example `stats.<domain>`, port 3000.
2. **Environment variables** in that resource:

   | Variable               | Value                                                      |
   | ---------------------- | ---------------------------------------------------------- |
   | `UMAMI_DB_PASSWORD`    | `openssl rand -hex 24`                                     |
   | `UMAMI_APP_SECRET`     | `openssl rand -hex 32`                                     |
   | `UMAMI_TWO_FACTOR_KEY` | `openssl rand -hex 32` (encrypts two-factor login secrets) |

3. **First login.** Umami starts with the login `admin` / `umami`: change the password at
   once and turn on two-factor login. Add one website per site (website, docs) or one for
   both, and copy its id.
4. **The sites.** Set, at build time (they are inlined into the pages):

   | Variable                            | Value                                               |
   | ----------------------------------- | --------------------------------------------------- |
   | `NEXT_PUBLIC_UMAMI_SRC`             | `https://stats.<domain>/script.js`                  |
   | `NEXT_PUBLIC_UMAMI_WEBSITE_ID`      | the website's id                                    |
   | `NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID` | optional: the docs' own id (default: the one above) |

   For the docs, set them on the sandbox resource (`compose.sandbox.yml` passes them to the
   docs build).

Events: `calculator_used` (first change to the home page calculator), `cta_clicked` with a
`cta` property (`header_get_started`, `hero_get_started`, `hero_pricing`, `calculator_lock`,
`faq_book_demo`, `footer_book_demo`), and on the docs `signup_started` (sandbox sign-up sent)
and `sandbox_key_created` (key shown). No event carries an email, a company or a key.

To upgrade, change the pinned tag in `compose.analytics.yml` after reading Umami's release
notes; the database migrates on start.
