# Decisions log

Every non-obvious choice, why it was made, and what was rejected. Newest phase last.

## Phase 0: Foundations (2026-12-01)

### Arc and Circle facts checked

Read on 2026-12-01 at docs.arc.io: `llms.txt`, `references/connect-to-arc.md`,
`references/rpc-endpoints.md`, `references/contract-addresses.md`,
`references/evm-differences.md`, `tutorials/install-arc-foundry.md`,
`tutorials/deploy-on-arc.md`.

| Fact                    | Value                                                                                                                                                                                   | Where used                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Testnet chain ID        | 5042002                                                                                                                                                                                 | `packages/config`                                              |
| Mainnet chain ID        | 5042                                                                                                                                                                                    | `packages/config` (locked)                                     |
| Testnet RPC             | `https://rpc.testnet.arc.io` (WS: `wss://rpc.testnet.arc.io`)                                                                                                                           | config, `foundry.toml`                                         |
| StableFX FxEscrow       | Testnet `0xd68256f4D69C6BbEcB873D8588AE0Dc6B8E22E10`, mainnet `0xe2E5F173576B513d994073CCbDaCBE027d43DFe6`; takers approve USDC to Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3` | Phase 1+ (settlement liquidity)                                |
| Testnet explorer        | `https://explorer.testnet.arc.io` (Blockscout)                                                                                                                                          | config, deploy script                                          |
| Faucet                  | `https://faucet.circle.com` (Arc Testnet, USDC or EURC)                                                                                                                                 | README                                                         |
| USDC (ERC-20 interface) | `0x3600000000000000000000000000000000000000`, 6 decimals, same on mainnet                                                                                                               | config                                                         |
| EURC (testnet)          | `0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a`, 6 decimals                                                                                                                                | config                                                         |
| EURC (mainnet)          | `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1`, 6 decimals (checked on-chain 2026-12-01)                                                                                                  | `packages/config` production profile (still locked)            |
| Gas token               | USDC. The native balance uses **18** decimals; the ERC-20 interface uses **6**; both are one balance                                                                                    | See "USDC decimals" below                                      |
| Fee floor               | Transactions with `maxFeePerGas` under 20 gwei are silently dropped                                                                                                                     | Testnet deploy uses 25 gwei; `config.chain.minMaxFeePerGasWei` |
| EVM baseline            | Osaka. `PREVRANDAO` = 0, no blob txs, value transfers to `address(0)` revert                                                                                                            | `foundry.toml` notes                                           |
| Contract verification   | Blockscout, `--verifier-url https://explorer.testnet.arc.io/api/`                                                                                                                       | `contracts/scripts/deploy-testnet.sh`                          |
| Arc Foundry             | Circle ships `arc-forge` / `arc-anvil` / `arc-cast`; stock Anvil does not reproduce Arc behaviour                                                                                       | Installed v0.8.0-4; see "Foundry build" below                  |

Not found in the docs: a recommended `solc` version or `evm_version`, Hardhat config.

### USDC decimals: always the ERC-20 interface

Arc exposes one USDC balance two ways: 18 decimals natively (`msg.value`, `address.balance`)
and 6 through the ERC-20 contract. Mixing them is a 10^12 error. **Rule:** all money logic
(contracts, backend, UI) uses the 6-decimal ERC-20 interface. Contracts never read
`msg.value` or native balances for amounts. `@certa/money` only knows 6-decimal assets.

### Money representation

- Amounts: `bigint` minor units (6 decimals), wrapped in `Money { minor, currency }`.
- Rates: `bigint` fixed point with 18 decimals (`Rate { scaled, base, quote }`).
- Every division takes an explicit rounding mode (`floor`, `ceil`, `halfEven`), so later phases
  must decide which way each rounding goes. This matters for "guaranteed amount" maths.
- API wire format: integer strings in minor units. Display: two decimals, half-even.
- ESLint bans `parseFloat`. Rejected: `decimal.js` / `big.js`. They are fine, but bigint is
  native, exact for integers, and maps 1:1 to `uint256` on-chain.

### Toolchain versions

| Tool        | Version                                 | Note                                                                                                                     |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Node        | 22 (`.nvmrc`)                           | Installed locally is 22.23                                                                                               |
| pnpm        | 12.18                                   | Install scripts are blocked by default; allowed: Prisma, esbuild. `msgpackr-extract` is denied (optional native add-on). |
| TypeScript  | 6.0                                     | **Not 7.0.** `typescript-eslint` 8.74 supports `<6.1`. Revisit when it supports TS 7.                                    |
| Prisma      | 7.10.1                                  | npm's `latest` tag points at `8.0.0-rc.36`, a release candidate. Pinned to the last stable.                              |
| Next.js     | 16.4.6                                  | App Router, Turbopack, Tailwind v4                                                                                       |
| Vitest      | 5.1                                     |                                                                                                                          |
| Fastify     | 5.12                                    |                                                                                                                          |
| BullMQ      | 6.7                                     | Uses `ioredis` 6 as its Redis backend                                                                                    |
| Arc Foundry | v0.8.0-4 (forge 1.7.1-dev), solc 0.8.30 | See below                                                                                                                |

### Foundry build: Arc Foundry only

All contract work uses Circle's Arc Foundry v0.8.0-4 (released 2026-11-02), installed as
`arc-forge`, `arc-cast` and `arc-anvil` in `~/.local/bin`, next to stock Foundry. Its README
warns that stock Foundry (and the `foundry-rs/foundry-toolchain` CI action) runs tests under
Ethereum rules and still reports them as passing. So:

- `foundry.toml` sets `network = "arc"` in the default profile. `arc-forge config --json`
  confirms `"network": "arc"`, and the `ci` profile inherits it.
- Every contracts script calls `arc-forge` / `arc-anvil`, never plain `forge` / `anvil`.
- Local install: the macOS arm64 archive, checked with `shasum -a 256 -c` against the published
  `.sha256` file and with `gh attestation verify --repo circlefin/arc-foundry`.
- CI downloads the `x86_64-unknown-linux-gnu` archive, checks it with `sha256sum -c` and installs
  the same three binaries. The version is pinned in `.github/workflows/ci.yml` (`ARC_FOUNDRY_VERSION`).
- Compile target stays `evm_version = "prague"`, at or below Arc's Osaka baseline as the
  README requires. On Arc, `evm_version` only picks bytecode; the Arc chainspec sets the rules.
- No hardfork is pinned. Local runs use the newest Arc hardfork, and forks auto-detect the
  network's own. A fork of testnet on 2026-12-01 reported hardfork `Zero6`. Pin one with
  `hardfork = "arc:zero6"` only to reproduce a specific network.

`forge-std` v1.17.0 is a git submodule. `pnpm install` runs `git submodule update --init`
in `postinstall`, so a fresh clone needs no extra step.

### Testnet deployment: Hello (2026-12-01)

| Item             | Value                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| Contract         | `Hello` (Phase 0 smoke test)                                                                                |
| Address          | `0x1e27507B4a0CB0C1b39938f7bF2bb244BdFD5ABC`                                                                |
| Explorer         | https://explorer.testnet.arc.io/address/0x1e27507B4a0CB0C1b39938f7bF2bb244BdFD5ABC (verified, solc 0.8.30)  |
| Tx               | `0xa8970230373cb518d1597e346a2159da76adacbb3b39a8e5e87d42d7ead908a3`, block 75075258                        |
| Gas              | 329,313 at 21 gwei effective (cap 40 gwei, tip 1 gwei)                                                      |
| Deployer / owner | `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`, a throwaway testnet-only key kept only in `.env` (gitignored) |

The address is in `packages/config/src/deployments.json` under chain `5042002`, and a test
checks that `sandbox` and `staging` load it. The broadcast record is in
`contracts/broadcast/DeployHello.s.sol/5042002/`.

### Local chain

`pnpm dev` runs `arc-anvil --network arc --chain-id 31337 --fork-url <Arc testnet>`, so Arc
rules apply and the real USDC and EURC contracts exist locally at their testnet addresses.
`arc-cast rpc anvil_nodeInfo` reports `network: arc`. `ARC_FORK=0` runs a blank, offline Arc chain.
Local addresses depend on fork state, so they are never committed. The sync script skips
chain 31337 and `contracts/deployments/31337.json` is gitignored. Phase 1 decides how local
services discover local contract addresses.

### Config

- One package (`@certa/config`), Zod-validated, fails fast and lists every problem.
- Environments: `local`, `sandbox`, `staging`, `production`. Same code, different values.
- `production` throws unless `ALLOW_MAINNET=true`. This is a guard against accidents, not a
  security control.
- Adapters are chosen per dependency with `CERTA_ADAPTER_<NAME>=mock|real`. A `real` slot with
  no adapter written yet is a stub that throws `AdapterNotConfiguredError` on first use, and
  health checks report it as failing.
- Risk and fee defaults follow the brief: $50K per lock, $250K per customer, $1M net per pair,
  60% pool utilisation, 7-day withdrawal notice, 0.30% fee, 30 s quote TTL, 60 s feed
  staleness, 0.15% (15 bps) max feed disagreement.
- Contract addresses come from `packages/config/src/deployments.json`, keyed by chain ID,
  and are written by `scripts/sync-deployments.mjs` after a deploy.

### Mocks

- Every mock is deterministic and driven by a `SimClock` plus a scenario. Steps are data or
  one-liners: `"USDC/EURC +3% at minute 5"`, `"feed chainlink stale at minute 2"`,
  `"feed stablefx skew +0.2% at minute 1"`, `"venue down at minute 3 for 60 seconds"`.
- The mock base rate is 1 USDC = 0.918 EURC, so $10,000 becomes the brief's €9,180 example.
- MockVenue simplification: it fills instantly at the primary feed price, and `entryRate` is
  the last fill rather than a size-weighted average. Phase 3 replaces this with real netting.
- MockKyb approves after 5 minutes of clock time, or rejects if the company name contains `REJECT`.

### Database

- Prisma 7 with the `prisma-client` generator and the `@prisma/adapter-pg` driver adapter.
- The only model so far is `AuditLog`. It is append-only, enforced by Postgres triggers that
  block `UPDATE`, `DELETE` and `TRUNCATE`, and tested. Domain tables land in Phase 4.
- Docker host ports are offset (54329, 63799) because this machine already runs Postgres and
  Redis on the default ports.

### Frontend

- Tailwind v4 tokens live in `packages/ui/src/styles.css`: one accent (deep teal), neutral
  ink and paper, light and dark, and tabular figures for numbers.
- shadcn/ui: no CLI install in Phase 0. The base components (Button, Input, Badge, Table,
  Money) are written in the same style. Add shadcn components per app when a phase needs
  them (dialogs, menus).
- `<Money>` is the only way the UI shows an amount. It always goes through `formatMoney`.
- ESLint uses `@next/eslint-plugin-next` rules on top of the shared config, not
  `eslint-config-next`, to avoid loading `typescript-eslint` twice.

### Ports

| Port         | What                                     |
| ------------ | ---------------------------------------- |
| 3000–3005    | web, runway, pool, partners, admin, docs |
| 4000, 4001   | api, pricing                             |
| 4010–4013    | hedger, risk, keeper, indexer health     |
| 8545         | local chain                              |
| 54329, 63799 | Postgres, Redis                          |

### Assumptions to confirm

1. Pair naming is `USDC/EURC`, with sides `sell_base` (customer delivers USDC) and `buy_base`.
2. v1 tenors are 7, 30 and 60 days (`TENORS_DAYS_V1`); the types allow any positive day count.
3. The repo lives at github.com/parry22/certa (private). `main` is the default branch; phase work lands through pull requests.
