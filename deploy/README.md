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

1. **Contracts.** Deploy the sandbox contracts to Arc testnet once:
   `pnpm --filter @certa/contracts deploy:sandbox:testnet`, then `node scripts/sync-deployments.mjs`
   and commit `packages/config`'s deployments file. Note the deploy block for
   `INDEXER_START_BLOCK`. Fund the pool, and the faucet wallet with testnet USDC and EURC from
   Circle's faucet (it has a CAPTCHA).
2. **Coolify.** New resource, "Docker Compose", from this repository; compose file
   `deploy/compose.sandbox.yml`. Give `api` and `docs` their domains (for example
   `sandbox-api.<domain>` and `docs.<domain>`); Coolify adds TLS.
3. **Environment variables** in the Coolify resource (secrets stay there, never in git):

   | Variable                          | Value                                                     |
   | --------------------------------- | --------------------------------------------------------- |
   | `POSTGRES_PASSWORD`               | `openssl rand -hex 24` (database owner, migrations only)  |
   | `APP_DB_USER`, `APP_DB_PASSWORD`  | the services' login (step 4)                              |
   | `CERTA_RPC_URL`                   | Arc testnet RPC                                           |
   | `CERTA_API_URL`, `CERTA_DOCS_URL` | the public URLs from step 2                               |
   | `CERTA_ENCRYPTION_KEY`            | `openssl rand -hex 32` (managed wallets, webhook secrets) |
   | `PRICER_PRIVATE_KEY`              | the quote signer (PRICER role on the sandbox LockManager) |
   | `KEEPER_PRIVATE_KEY`              | KEEPER role                                               |
   | `COMPLIANCE_PRIVATE_KEY`          | COMPLIANCE role (`setKyb`)                                |
   | `FEEDER_PRIVATE_KEY`              | FEEDER role on both stand-in price feeds                  |
   | `SANDBOX_TIME_TRAVEL_PRIVATE_KEY` | TIME_TRAVEL role on the sandbox LockManager               |
   | `FAUCET_PRIVATE_KEY`              | the faucet wallet                                         |
   | `RISK_PRIVATE_KEY`                | RISK role on the sandbox RiskManager (hedger's risk loop) |
   | `INDEXER_START_BLOCK`             | the sandbox deploy block                                  |
   | `API_TRUST_PROXY` (optional)      | proxy IPs or CIDRs (comma list) trusted for the client IP |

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

## Prices

The sandbox quotes on mock prices: the real price-feed adapter is not written yet, and test
tokens carry no value (decision 2026-12-03 in docs/decisions.md). The API and pricing service
allow mock prices only with `CERTA_ENV=sandbox`, `CERTA_DEPLOYMENT=sandbox` and Arc testnet.
The keeper pushes the same price to the on-chain stand-in feeds every minute when they are
20 minutes old or 5 bps off, so LockManager's oracle check passes. If the keeper stops for
over an hour, the feeds go stale and new locks fail with `StalePrice` until it is back.

DeployCerta grants FEEDER to the deployer. Grant it to a separate feeder key on both feeds
(`grantRole(FEEDER, feeder)` as the admin) rather than putting the deployer key on the VPS.
