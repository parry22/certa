# WeaveOS

The FX certainty layer for stablecoin payments: lock today's exchange rate for a future
USDC/EURC payment, hedged automatically and settled on [Arc](https://docs.arc.io).
The name lives in one config value (`CERTA_PRODUCT_NAME`, default `WeaveOS`).

## Quick start

Needs Node 22+, pnpm 12, Docker, and [Arc Foundry](https://github.com/circlefin/arc-foundry) (`arc-forge`, `arc-anvil`, `arc-cast` on `PATH`; see docs/decisions.md).

```bash
cp .env.example .env
pnpm install
pnpm dev
```

`pnpm dev` starts Postgres and Redis (Docker), applies migrations, then runs every app,
service and a local Arc-testnet fork. Set `ARC_FORK=0` to run the local chain offline.
Testnet USDC and EURC (for deploys and the end-to-end lock): https://faucet.circle.com.

| What                                              | URL                          |
| ------------------------------------------------- | ---------------------------- |
| Website, Runway Lock, Pool, Partners, Admin, Docs | http://localhost:3000 – 3005 |
| API, pricing (`/health`)                          | http://localhost:4000, 4001  |
| Hedger, risk, keeper, indexer (`/health`)         | http://localhost:4010 – 4013 |
| Local chain (chain ID 31337)                      | http://localhost:8545        |

## Layout

```
contracts/   Foundry project (Solidity, tests, deploy scripts)
services/    api, pricing (Fastify) · hedger, risk, keeper, indexer (BullMQ workers)
apps/        web, runway, pool, partners, admin, docs (Next.js)
packages/    money · config · types · adapters · db · runtime · hedging · ui · tsconfig · eslint-config
docs/        decisions.md: every non-obvious choice and why
```

Rules that hold everywhere: amounts are exact (`@certa/money`, bigint minor units, never
floats); every outside dependency is an interface in `@certa/adapters` with a scriptable
mock, picked by `CERTA_ADAPTER_*=mock|real`; secrets only come from `.env`.

## Commands

| Command                                                         | Does                                                                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm test` / `lint` / `typecheck` / `build`                    | Run across the whole repo (Turborepo)                                                                       |
| `pnpm test:contracts`                                           | Foundry tests, under Arc rules (`arc-forge`)                                                                |
| `pnpm db:migrate`                                               | Create and apply a Prisma migration                                                                         |
| `pnpm contracts:deploy:local`                                   | Deploy all contracts to the local chain                                                                     |
| `pnpm contracts:deploy:testnet`                                 | Deploy and verify all contracts on Arc testnet (needs `DEPLOYER_PRIVATE_KEY`)                               |
| `pnpm --filter @certa/contracts e2e:create` / `e2e:settle <id>` | One full lock on a live chain: quote, create, then settle after maturity (`NETWORK=local` or `arc_testnet`) |
| `pnpm --filter @certa/contracts e2e:hedge`                      | v1.2: draw hedge margin through HedgeVault to a stand-in venue and return it (after `e2e:create`)           |
| `pnpm --filter @certa/contracts coverage`                       | Contract coverage summary                                                                                   |
| `pnpm --filter @certa/hedging chain:pause-and-settle`           | Phase 3 acceptance on the local chain: the risk monitor pauses, every lock still settles exactly            |
| `pnpm infra:down`                                               | Stop Postgres and Redis                                                                                     |

## Admin API

Off unless `ADMIN_API_TOKEN` is set; every call needs `Authorization: Bearer <token>`.

| Route                                   | Does                                                                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/reconciliation/unreviewed`  | Reconciliation runs with mismatches that no one has reviewed yet                                                                                                                                              |
| `POST /admin/reconciliation/:id/review` | Body `{ "actor": "...", "reason": "at least 10 characters" }`. Marks the run reviewed, resolves its risk event and writes the audit log, in one transaction. It never unpauses: ADMIN does that on-chain (D8) |

## Database roles

Migrations run as the table owner (`MIGRATE_DATABASE_URL`, or `DATABASE_URL` when unset). The
services connect as a login in the `certa_app` role, which can read and write rows but cannot
delete, truncate, change append-only tables, alter tables or disable triggers. Create one per
environment with `packages/db/scripts/app-login.sql`. In `staging` and `production` the
services refuse to start as the owner or a superuser.

## Environments

`CERTA_ENV` picks one; only config differs, never code.

| Env          | Chain                                       | Money                                                  |
| ------------ | ------------------------------------------- | ------------------------------------------------------ |
| `local`      | Anvil fork of Arc testnet (31337)           | Test                                                   |
| `sandbox`    | Arc testnet (5042002), public to developers | Test                                                   |
| `staging`    | Arc testnet (5042002), internal             | Test                                                   |
| `production` | Arc mainnet (5042)                          | **Locked** until legal sign-off (`ALLOW_MAINNET=true`) |
