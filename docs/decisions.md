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

## Phase 1: Smart contracts on Arc (2026-12-01)

### Decisions approved

| #   | Decision              | Choice                                                                                                                               |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Upgradeability        | **None in v1.** No proxies. Fix by pause, redeploy, migrate                                                                          |
| 2   | Deposit and fee       | Both in USDC at creation. Deposit 5–10% of the USDC notional (set by the quote, bounded on-chain). Fee bounded at 1%                 |
| 3   | EURC at maturity      | Settlement holds a USDC/EURC float, topped up by TREASURY (buying EURC through StableFX). Exact payout or `InsufficientFloat` revert |
| 4   | Pool reserve per lock | 10% of the USDC notional, inside the 60% utilisation cap                                                                             |
| 5   | Default grace         | 48 hours after maturity; then KEEPER seizes the deposit to the pool                                                                  |
| 6   | Fee split             | 50% pool / 50% protocol; partner share comes out of the protocol half                                                                |
| 7   | Min tenor             | 7 days on mainnet; 10 minutes on testnet and local (deploy-time `MIN_TENOR`)                                                         |
| 8   | ADMIN                 | Deployer EOA on testnet; a Safe on mainnet                                                                                           |

Also decided while building (within the approved plan):

- **Roles added beyond the brief:** COMPLIANCE (KYB allowlist), TREASURY (float withdrawals),
  FEEDER (pushed prices), OPERATOR (contract-to-contract only). ADMIN alone sets limits; RISK
  and PAUSER can only pause; only ADMIN unpauses.
- **Approvals:** customers approve LockManager for USDC (deposit and fee, plus any cancel cost
  above the deposit) and Settlement for the token they deliver.
- **Oracle sanity band:** a quote's rate must be within 3% of the oracle mid (covers forward
  points and fees on tenors up to a year, while catching a compromised PRICER key).
- **Cancellation cost goes to the pool**, which bears the hedge unwind.
- **Pull payments:** failed payouts and refunds stay claimable by the same address only.
- **Events:** `LockCreated` carries the full `Lock` struct as one tuple for the indexer.

Full list of admin powers and assumptions: [audit/admin-powers-and-assumptions.md](audit/admin-powers-and-assumptions.md).

### EUR/USD oracle on Arc: none confirmed

Checked 2026-12-01: Chainlink's address page returned 404 and its feed explorer rate-limited
us. Pyth lists Arc (mainnet Core `0x8250f4aF4B972684F7b336503E2D6dFeDeB1487a`; testnet has
only Pyth Pro `0xACeA761c27A909d4D3895128EBe6370FDE2dF481`, which stores no price). No FX
feed ID was confirmed. RedStone's list showed no Arc entry in the part that loaded.
Chronicle and Stork were not checked.

So `OracleAdapter` reads any `AggregatorV3`-shaped source, and testnet uses two
`PushedPriceFeed`s fed by one key. **Open before mainnet:** wire an independent source
(Chainlink if it lists Arc EUR/USD, or a Pyth Core wrapper) as the primary, and keep
StableFX as the pushed secondary.

### Test results

- 84 tests under Arc rules (`arc-forge`, `network = "arc"`): unit tests for every function
  and revert, fuzz tests (1,000 runs locally, 5,000 in CI) on amounts, rates and tenors, the
  brief's six scenarios, and invariants (256×64 locally, 512×128 in CI).
- Coverage 100% lines, statements, branches and functions on every contract in `src/`.
- The three brief invariants, plus exposure bookkeeping, hold across randomised create,
  settle, default, cancel, pause, market-move and time-jump sequences.

### Gotchas found

- **Arc rejects transactions from protocol-blocked senders** (`transaction validation error:
Blocked address`). The invariant fuzzer's random senders hit this, so the invariant test
  pins `targetSender` to ordinary addresses.
- **`arc-forge coverage` leaves instrumented artifacts** that make `forge script` fail with
  `No contract bytecode`. Run `arc-forge build --force` after coverage.
- **Blockscout rate-limits verification** ("Too many requests"). Deploy-time `--verify` gets
  through about two contracts; the rest are re-verified one at a time with pauses.

### Testnet deployment (2026-12-01)

27 transactions, blocks 75079527–75079542, 11.75M gas in total. The deployer
`0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E` holds every role (testnet only).

| Contract                      | Address                                      |
| ----------------------------- | -------------------------------------------- |
| LockManager                   | `0x31A17F05f5E79A4bAf2644a56D011EDA85B91441` |
| Settlement                    | `0x7320f85922305973E0219B0188c6c4e41c9B95C8` |
| CertaPool                     | `0xD4ef73ae666457913fA8c7d56b67d08B5d472151` |
| CollateralEscrow              | `0xF112b183F0AB710E56c9e4C68B43dA716A9AC264` |
| RiskManager                   | `0xD9e45d147d7158E3e380542E9C5510009fc6A5eB` |
| OracleAdapter                 | `0x728a576FAf76632081daf7fCAEb93e323f8Ec14C` |
| FeeRouter                     | `0x846462eC5d39830D0cA00af8a960E712A321754B` |
| PriceFeedPrimary (stand-in)   | `0x0e33ddd48471344a2eDDA55273ffC55caafefF35` |
| PriceFeedSecondary (stand-in) | `0xFCc78D1D303f8b502C40e7fD8032176d28713c43` |

Explorer: `https://explorer.testnet.arc.io/address/<address>`. Testnet parameters: minimum
tenor 10 minutes, the brief's limits, 7-day pool notice, 48-hour grace, initial rate 0.918.

**End-to-end lock on testnet:** 5 USDC sold for 4.59 EURC at 0.918, a 10-minute tenor,
0.25 USDC deposit, 0.015 USDC fee.

| Step                | Tx                                                                   | Block    |
| ------------------- | -------------------------------------------------------------------- | -------- |
| createLock (lock 1) | `0xf9348c4e50a00edc63244db097c4c68c2285815dd96e7963ce2b9d5db8b7ad82` | 75080264 |
| settle (lock 1)     | `0xae4e4466b0c1b92d901eaeb214d479176bbf6a8717f3626a9e9d11626050c917` | 75081698 |

The script asserted the payout: exactly 4,590,000 EURC minor units (4.59 EURC).

**Verification:** forge's `--verify` uses Blockscout's v1 API, which rate-limits after about
two contracts. The rest were verified through the v2 endpoint
(`POST /api/v2/smart-contracts/<address>/verification/via/standard-input`) with the standard
JSON from `arc-forge verify-contract --show-standard-json-input`, which accepted them right away.
