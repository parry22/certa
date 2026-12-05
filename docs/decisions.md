# Decisions log

Every non-obvious choice, why it was made, and what was rejected. Newest phase last.

## Phase 0: Foundations (2026-12-01)

### Arc and Circle facts checked

Read on 2026-12-01 at docs.arc.io: `llms.txt`, `references/connect-to-arc.md`,
`references/rpc-endpoints.md`, `references/contract-addresses.md`,
`references/evm-differences.md`, `tutorials/install-arc-foundry.md`,
`tutorials/deploy-on-arc.md`.

| Fact                    | Value                                                                                                                                                                                   | Where used                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Testnet chain ID        | 5042002                                                                                                                                                                                 | `packages/config`                                                                |
| Mainnet chain ID        | 5042                                                                                                                                                                                    | `packages/config` (locked)                                                       |
| Testnet RPC             | `https://rpc.testnet.arc.io` (WS: `wss://rpc.testnet.arc.io`)                                                                                                                           | config, `foundry.toml`                                                           |
| StableFX FxEscrow       | Testnet `0xd68256f4D69C6BbEcB873D8588AE0Dc6B8E22E10`, mainnet `0xe2E5F173576B513d994073CCbDaCBE027d43DFe6`; takers approve USDC to Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3` | Phase 1+ (settlement liquidity)                                                  |
| Testnet explorer        | `https://explorer.testnet.arc.io` (Blockscout)                                                                                                                                          | config, deploy script                                                            |
| Faucet                  | `https://faucet.circle.com` (Arc Testnet, USDC or EURC)                                                                                                                                 | README                                                                           |
| USDC (ERC-20 interface) | `0x3600000000000000000000000000000000000000`, 6 decimals, same on mainnet                                                                                                               | config                                                                           |
| EURC (testnet)          | `0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a`, 6 decimals                                                                                                                                | config                                                                           |
| EURC (mainnet)          | `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1`, 6 decimals (checked on-chain 2026-12-01)                                                                                                  | `packages/config` production profile (still locked)                              |
| Gas token               | USDC. The native balance uses **18** decimals; the ERC-20 interface uses **6**; both are one balance                                                                                    | See "USDC decimals" below                                                        |
| Fee floor               | Transactions with `maxFeePerGas` under 20 gwei are silently dropped                                                                                                                     | Testnet scripts use a 40 gwei cap, 1 gwei tip; `config.chain.minMaxFeePerGasWei` |
| EVM baseline            | Osaka. `PREVRANDAO` = 0, no blob txs, value transfers to `address(0)` revert                                                                                                            | `foundry.toml` notes                                                             |
| Contract verification   | Blockscout, `--verifier-url https://explorer.testnet.arc.io/api/`                                                                                                                       | `contracts/scripts/deploy-testnet.sh`                                            |
| Arc Foundry             | Circle ships `arc-forge` / `arc-anvil` / `arc-cast`; stock Anvil does not reproduce Arc behaviour                                                                                       | Installed v0.8.0-4; see "Foundry build" below                                    |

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
- CI downloads the `x86_64-unknown-linux-gnu` archive, checks it against a SHA-256 pinned in
  `.github/workflows/ci.yml` (`ARC_FOUNDRY_SHA256`, not the release's own `.sha256` file) and
  with `gh attestation verify`, then installs the same three binaries. The version is pinned
  there too (`ARC_FOUNDRY_VERSION`).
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
chain 31337 and `contracts/deployments/31337.json` is gitignored. The `local` config profile
reads that file at load time when it exists (written by `pnpm contracts:deploy:local`), and
has no contract addresses when it doesn't.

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
  staleness for quoting, 0.15% (15 bps) max feed disagreement. The on-chain oracle check is a
  looser 1 h backstop (`pricing.onchainMaxFeedStalenessSeconds`; see "Review fixes" below).
- Arc mainnet RPC and explorer URLs in the `production` profile were not on the docs pages
  read above. Check them before mainnet.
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

| #   | Decision              | Choice                                                                                                                                                              |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Upgradeability        | **None in v1.** No proxies. Fix by pause, redeploy, migrate                                                                                                         |
| 2   | Deposit and fee       | Both in USDC at creation. Deposit 5–10% of the USDC notional (set by the quote, bounded on-chain). Fee capped at 1% (`maxFeeBps` 100; `setParams` refuses over 10%) |
| 3   | EURC at maturity      | Settlement holds a USDC/EURC float, topped up by TREASURY (buying EURC through StableFX). Exact payout; a short float is owed (Q1 below)                            |
| 4   | Pool reserve per lock | 10% of the USDC notional, inside the 60% utilisation cap                                                                                                            |
| 5   | Default grace         | 48 hours after maturity; then KEEPER seizes the deposit to the pool                                                                                                 |
| 6   | Fee split             | 50% pool / 50% protocol; partner share comes out of the protocol half                                                                                               |
| 7   | Min tenor             | ~~7 days on mainnet~~ 1 hour on mainnet since 2026-12-02 (weekend and intraday locks); 10 minutes on testnet and local (deploy-time `MIN_TENOR`)                    |
| 8   | ADMIN                 | Deployer EOA on testnet; a Safe on mainnet                                                                                                                          |

Also decided while building (within the approved plan):

- **Roles added beyond the brief:** COMPLIANCE (KYB allowlist), TREASURY (float withdrawals),
  FEEDER (pushed prices), OPERATOR (contract-to-contract only). ADMIN alone sets limits; RISK
  and PAUSER can only pause; only ADMIN unpauses.
- **Approvals:** customers approve LockManager for USDC (deposit, fee and any partner markup, plus any cancel cost
  above the deposit) and Settlement for the token they deliver.
- **Oracle sanity band:** a quote's rate must be within 3% of the oracle mid (covers forward
  points and fees on tenors up to a year, while catching a compromised PRICER key).
- **Cancellation cost goes to the pool**, which bears the hedge unwind.
- **Pull payments:** failed payouts and refunds stay claimable by the same address only.
- **Events:** `LockCreated` carries the full `Lock` struct as one tuple for the indexer.
- **Function names differ from the brief's table** where the brief's shape could not hold:
  | Brief                                          | Code                                                          | Why                                                                                        |
  | ---------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
  | `cancelLock(id)`                               | `cancelLock(id, cancelQuote, signature)`                      | The cancel cost is priced off-chain and signed by PRICER, like a quote                     |
  | CollateralEscrow `deposit`, `release`, `seize` | `recordDeposit`, `release(lockId, to, amount)`                | Seizing is a release to the pool; LockManager and Settlement both hold OPERATOR            |
  | CertaPool `requestWithdraw`, `withdraw`        | `requestRedeem(shares, receiver)`, `claim(requestId, shares)` | Requests are in shares; ERC-4626 `withdraw`/`redeem` revert so the notice can't be skipped |
  | FeeRouter `distribute(lockId)`                 | `distribute(lockId, fee, partnerId, markup)`                  | The router holds no lock data; LockManager passes the amounts (markup since v1.1)          |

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
  through about two contracts. Verify the rest through the v2 endpoint (see "Verification"
  below), which is not rate-limited the same way.

### Testnet deployment (2026-12-01)

Superseded on 2026-12-02 by the redeploy under "Review fixes after Phase 1" below. These
contracts are still on testnet but no longer in config.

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

## Review fixes after Phase 1 (2026-12-02)

Two independent reviews of Phases 0 and 1 (contracts; TypeScript, infra and CI) found no
high-severity contract bug. Everything they found is fixed on branch `fix/review-phase-0-1`.

### Decisions approved

| #   | Problem                                                                                              | Decision                                                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | A short EURC float made `settle` revert, after which KEEPER could seize a willing customer's deposit | **Settle, owe the payout.** `settle` always takes the delivery, returns the deposit and closes the lock as Settled. If the float can't cover the payout, the exact amount is recorded as owed to the receiver (`PayoutOwed`), claimable by them only once the float is refilled. TREASURY can never withdraw owed float. `floatShortfall(token)` shows the gap |
| Q2  | An LP could queue a withdrawal at deposit time and later claim with no notice, while still earning   | **Claims pay the lower of the value at request and at claim.** Queued shares take losses but earn nothing, so queuing early gains nothing                                                                                                                                                                                                                      |
| Q3  | LP claims could push pool utilisation above the 60% cap                                              | **Claims respect the cap**, read from RiskManager (`maxUtilisationBps`). Partial claims are allowed (`claim(requestId, shares)`). The queue is still not first-in-first-out                                                                                                                                                                                    |
| Q4  | `setGracePeriod` applied to existing locks, so ADMIN could cut the promised 48h                      | **Lowering never shortens an existing lock.** A lock gets the largest of the current grace, the grace in force when its block began, and any grace set during that block. Raising helps existing locks                                                                                                                                                         |
| Q5  | On-chain feed staleness 1 h; config said 60 s                                                        | **Keep both, named.** 60 s is the pricing engine's quoting limit (`pricing.maxFeedStalenessSeconds`). 1 h is the on-chain backstop (`ONCHAIN_MAX_STALENESS` in the deploy script, `pricing.onchainMaxFeedStalenessSeconds` in config), because real feeds update far less often than every minute                                                              |

### Other contract fixes

- **Zero reserve:** a lock whose reserve rounded to 0 could never settle, cancel or default.
  `createLock` now reverts `ReserveTooSmall` (the smallest lock at a 10% reserve is 10 minor units).
- **Deferred payments to the pool:** if USDC ever blocked the pool, a seized deposit or cancel
  cost owed to it would have been stuck. `CertaPool.collectDeferred(from)` claims it (anyone
  may call; funds only reach the pool).
- **Claims wait for funding:** a claim larger than the contract's balance reverts
  `ClaimNotYetFunded` instead of a token error.
- `Roles.sol` comment corrected: RISK only pauses; ADMIN alone sets limits.
- The testnet deploy script no longer passes the key on the command line (it was visible in `ps`).

The invariant fuzzer found two more grace edge cases while these were built (a lower grace set
in the same block as a lock's creation, before or after it). Both are covered by the rule in Q4
and by unit tests.

### Other TypeScript, infra and CI fixes

- **Money tests now test the source.** Compiled `index.js`/`.d.ts` files committed in
  `packages/money/src` shadowed `index.ts`, so the tests ran stale code. They are deleted,
  gitignored, and `scripts/check-src-artifacts.mjs` (run by `pnpm lint`) fails if any return.
- **Health checks:** every check times out after 2 s (503 instead of hanging when Redis is
  down); the API reports stub adapters as failing; pricing applies the staleness and
  disagreement limits; workers report failing when the BullMQ worker stops.
- **Shutdown:** 10 s overall timeout; a second signal forces exit.
- **Schemas:** `rateSchema` no longer throws from `safeParse`; amounts that are `uint256`
  on-chain are non-negative; fee, deposit and reserve are USDC; Quote, Lock and the new
  CancelQuote schemas mirror `Types.sol` (maturity in unix seconds).
- **Mocks:** `MockYieldSource` is true simple interest, independent of how often it is
  polled; a frozen `MockPriceFeed` no longer moves.
- **Money:** `assertAsset` rejects prototype keys; `formatRate` rounds half-up.
- **Env:** Turborepo now passes `ARC_FORK`, `ARC_TESTNET_RPC_URL` and `CERTA_*` to `pnpm dev`;
  Next apps load the root `.env`, so `CERTA_PRODUCT_NAME` reaches them; `FOUNDRY_PROFILE` is
  part of the cache hash.
- **CI:** the Arc Foundry archive is checked against a pinned SHA-256 and its build attestation.

### Testnet redeploy (2026-12-02)

The fixed contracts replace the Phase 1 set (not upgradeable, so a fresh deploy). 28
transactions, blocks 75105740–75105760, 12.57M gas in total. Same parameters as Phase 1.
All are verified on Blockscout (Hello is unchanged).

| Contract                      | Address                                      |
| ----------------------------- | -------------------------------------------- |
| LockManager                   | `0xC02E072328C2469Dee00E07AF5585E76322bd2b4` |
| Settlement                    | `0x9ED14Edd0e56544e16D41620d7fF2537B27019d7` |
| CertaPool                     | `0x2B5021910134a107616A5B70c62743A39cd8EC79` |
| CollateralEscrow              | `0xA8Cff77Fa0A0F42df628c419d07891035Ba6e1CD` |
| RiskManager                   | `0x3ba04bE2DD38C27ECb55A09EA993E0F9D974F347` |
| OracleAdapter                 | `0xFda87B16e7D608B52754FFB6a109a1d123520433` |
| FeeRouter                     | `0x88b74AC6b2840f3FD7d92A442d9be5b5fa645694` |
| PriceFeedPrimary (stand-in)   | `0x58505003AE624De8f1BAEcE4463db9829D999CA9` |
| PriceFeedSecondary (stand-in) | `0x0b9077Cf1DA86dB6D85b295bE82e5AE9D55f1C07` |

**End-to-end lock on the new set:** 5 USDC sold for 4.59 EURC at 0.918, a 10-minute tenor.
The script asserted the payout: exactly 4,590,000 EURC minor units.

| Step                | Tx                                                                   | Block    |
| ------------------- | -------------------------------------------------------------------- | -------- |
| createLock (lock 1) | `0x6a559e92c8a25fa3c3553bae6858122ac66619aba727d72b4a781a6ad17a3923` | 75106730 |
| settle (lock 1)     | `0xa62bc04aed10ad60ece1918a85ebba761b41fffe6ad7e1b1fb7e100e0d0f3458` | 75108211 |

### Known, not fixed

- ~~The app connects to Postgres as the table owner, which can disable the audit-log trigger.~~
  Fixed 2026-12-03: services connect as a non-owner `certa_app` login (see "Gaps closed
  before Phase 4").
- A future LockManager must come with a new pool and escrow ("fixed set"); reusing them would
  collide on lock IDs.

### Tests

97 contract tests under Arc rules, 8 invariants (512×128 in CI), 100% line, statement, branch
and function coverage on every contract in `src/`. New invariants: owed payouts fully
recorded, grace never shortened, LP claims within the cap and the value at request.

## Landing page, built ahead of Phase 6 (2026-12-02)

- Built at your request after Phase 1 approval, in `apps/web`, with the design-taste-frontend
  skill: direction "The product performs" (seed 1909768888), green-black and bone, Switzer.
  The pictures are the product's own interface fragments filled with lock 1's real testnet
  records, plus one public-domain 1908 chart of Atlantic telegraph cables.
- Positioning follows the competitor review in [roadmap.md](roadmap.md): the category named
  plainly ("FX hedging, settled on-chain"), loss framing on the real 12-month EUR/USD swing,
  "keep your bank, exchange and wallets", a bank FX desk comparison, a four-step process that
  starts with onboarding, and "Book a demo" as the primary action. "Know the number." is not used.
- Every figure is real or labelled: ECB reference rates (committed snapshot, refresh with
  `node apps/web/scripts/fetch-ecb.mjs`), testnet transactions, deployed risk limits. The
  calculator is indicative (spot, before forward points); FAQ answers and legal text are drafts.
- The demo and access requests open an email to `NEXT_PUBLIC_CERTA_ACCESS_EMAIL` (placeholder
  `access@certa.example`) until a CRM or scheduler is chosen.

## Decisions after the competitor review (2026-12-02)

| Decision                   | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Weekend and intraday locks | **Yes.** Locks from 1 hour to 72 hours, for OTC desks, ramps and liquidity providers, alongside 7–720 day locks. Replaces the Phase 1 "7-day minimum on mainnet" decision: `minTenor` becomes 1 hour on every network (a `setParams` change, no contract change). Needs a 24/7 hedge venue on Arc before mainnet (see the venue research in [roadmap.md](roadmap.md))                                                                                                                                                           |
| Partner markup             | **Crebit's model.** A platform admin may add `spreadPercent` to any quote it requests for one of its members: 0 to 5% of the USDC notional, up to 8 decimal places, chosen per quote, never a saved default. It is added to the upfront fee; the locked rate, deposit and settlement amount do not change. It is frozen on the quote and paid to the platform once, when the lock is created. Contract change for v1.1: the signed quote carries the markup amount and FeeRouter pays it to the partner in the same transaction |
| Pricing defaults (Phase 2) | **Approved as recommended.** Interest rates from configured reference rates (€STR, SOFR) until a venue's funding rate is wired in Phase 3; hedge cost = 2 bps venue fee + slippage from order-book depth + expected funding over the tenor; risk buffer = k × σ × √t with k = 0.5 (lowered to 0.1 after the Phase 2 backtest), halved for quotes that reduce net exposure; fee 0.30%; every rounding goes against the customer by at most 1 minor unit                                                                          |

### Landing page redesign (2026-12-02)

Feedback: too text-heavy, not premium. Re-dealt the design direction for that reason: **"The dark
room"** (seed 1431864696), palette and type kept. One dark field with lit exhibits. The hero
crossfades three archival prints of the Atlantic cable (Harper's Weekly 1865; R. C. Dudley 1865,
The Met, CC0; Wilkinson 1908) beside the 1865 cable cross-section (Museums Victoria, CC BY 4.0).
The calculator is a headline you type into. Proof is five figure lines beside a NASA night-Earth
clip (public domain). How it works is a four-stage slider driving real lock 1 records.
Capabilities are a command menu, with planned items marked. Then one infrastructure sentence,
open questions, a demo dialog on the accent colour and an inverted footer. Copy dropped from about
1,150 words to about 450. The infrastructure sentence names Arc venues as "designed to work
with": none is integrated yet. Credits for every picture are in `apps/web/data/image-credits.json`
and the footer.

## Phase 2: Pricing engine (2026-12-02)

### What was built

- **`packages/pricing-model`**: the formula as pure integer maths (18-decimal fixed point, no
  floats). Fair forward by covered interest parity, F = S × (1 + r_EUR·t) / (1 + r_USD·t), with t
  in ACT/365 years. Then hedge cost (venue fee + slippage that grows linearly to 10 bps at full
  venue depth + funding × t), risk buffer (k × σ × √t, halved when the lock reduces net exposure),
  fee, deposit and partner markup. Every rounding is against the customer by at most one unit of
  the last place, and matches LockManager's amount check.
- **20 worked examples** in `packages/pricing-model/examples/examples.csv`, produced by an
  independent Python `Decimal` implementation (`make_examples.py`, 60 significant digits,
  rounding only at the end). The engine reproduces every row: the rate within 1e-17 and amounts
  within one minor unit (exact for fee, deposit and markup).
- **`services/pricing`**: `POST /quotes`, `GET /quotes/:id`, `GET`/`PUT /params`.
  - Two fresh price sources (no quote if either is older than 60 s or they differ by more
    than 0.15%), mid of the two as spot.
  - RiskManager's own `checkNewLock` read before signing, with the breached limit named in
    plain words.
  - Venue depth and net exposure feed the price.
  - EIP-712 signature by the PRICER key; 30-second expiry; random 256-bit nonce.
  - Rate limit of 30 quotes a minute per API key (Redis).
  - Every quote stored with all components; quote rows are append-only.
- **Pricing parameters** default from config and change only through `PUT /params` with the
  admin token. Each change is a new immutable version row plus an `audit_log` entry in one
  transaction, and every quote records the version it used.
- **Tenors** from 1 hour to 365 days, by `tenorSeconds` or an exact `maturity` date.

### Defaults

| Input                                        | Value              | Source                                                             |
| -------------------------------------------- | ------------------ | ------------------------------------------------------------------ |
| USD reference rate                           | 4.03%              | SOFR, New York Fed, 30 Nov 2026                                    |
| EUR reference rate                           | 2.445%             | €STR, ECB, 30 Nov 2026                                             |
| Volatility                                   | 5.53%              | Realised EUR/USD, ECB daily fixings, Dec 2025 – Nov 2026           |
| Venue fee / slippage at full depth / funding | 2 bps / 10 bps / 0 | Approved; funding is wired with a venue in Phase 3                 |
| k / fee / deposit                            | 0.1 / 30 bps / 5%  | k approved at 0.5, lowered to 0.1 on 2026-12-02 after the backtest |

### Results

- Local latency over 200 quotes: p50 3.7 ms, p95 69 ms (target: under 300 ms).
- Backtest over 12 months of ECB data and 1,908 locks: [backtest.md](backtest.md).
  Hedged, the book keeps the fee and buffer on every lock. Unhedged, it would have lost money
  on up to 60% of locks (60-day locks where the customer buys USDC).

### Risk buffer: k lowered to 0.1 (2026-12-02)

At the first approved k of 0.5, the risk buffer dominated the price. All-in cost on a 10,000 USDC
lock was about 0.44% (1 day), 0.68% (7 days), 1.1% (30 days) and 1.4% (60 days), against Crebit's
advertised "from ~0.1%". Once every lock is hedged, the buffer only has to cover hedge slippage
and the gap between quote and hedge, so it was almost pure margin. **Decision: k = 0.1.**

After the change the backtest gives an all-in cost of about 0.33% (1 day), 0.38% (7 days), 0.46%
(30 days) and 0.52% (60 days); the 0.30% fee is now most of the price. The hedged book still
earns on every tenor ($79,483 on 1,908 locks). Unhedged, it would have lost on 30- and 60-day
locks where the customer buys USDC, which confirms every lock must be hedged (Phase 3).

### Contracts v1.1 and testnet acceptance

- **Partner markup** in the signed quote. Quote fields, in order: customer, receiver, pairId,
  side, deliverAmount, receiveAmount, rate, fee, **partnerMarkup**, deposit, maturity, expiry,
  nonce, partnerId.
  - LockManager caps the markup with `maxMarkupBps` (≤ 500) and requires an active partner.
  - FeeRouter pays the whole markup to the partner in the lock's own transaction (`MarkupPaid`).
  - `LockCreated` carries the fee and markup.
- **Intraday locks.** Nothing on-chain assumed day-long tenors; 1-hour and 72-hour locks are tested.
- **Tests.** 122 contract tests, 100% line, branch and function coverage. Two new invariants: the
  partner is paid exactly, and FeeRouter holds nothing but deferred claims.
- **Invariant handler fix.** The fuzzer could call two set-up functions on the handler and rewire
  it mid-run, so earlier float and grace runs were weaker than they looked. Fixed; reverts are
  now 0.
- **v1.1 on Arc testnet (2026-12-02)**, verified on Blockscout:

| Contract           | Address                                      |
| ------------------ | -------------------------------------------- |
| LockManager        | `0x5Cd8B56936DDeD580ecE2294b49981FE23757eCA` |
| Settlement         | `0x145d6e23a81bc6dB2540a1bB1509245364c39adc` |
| CertaPool          | `0xfE898009497901083E123E810CC2d25dD84C9492` |
| CollateralEscrow   | `0x4a0d00970315E1901d1FD334Be5FE8d1aD747D03` |
| RiskManager        | `0xC4F154564ee6FBc0eb264115945A4812773D3486` |
| OracleAdapter      | `0xE360ee9A075cEeaFb305cE83C42574e5541040BD` |
| FeeRouter          | `0x22c773194a3E5c84df5C62e92F957b22e824cDa3` |
| PriceFeedPrimary   | `0xB806C276c7EcEC84a2B1B5E9CdD33f1A497cc3c2` |
| PriceFeedSecondary | `0x2CFa58Ac9F0baF22c77c4c860D85C2c39a74B4e8` |

- **Acceptance** (`pnpm --filter @certa/pricing testnet:lock`). The engine signs and LockManager
  v1.1 checks:
  - A tampered quote reverts `InvalidSignature`.
  - An expired quote reverts `QuoteExpired`.
  - Lock 1, a 1-hour lock, is created in tx
    `0x74b19d85c1c8de74e2d5f562a04734d28d2d54b8b4bbf85057d2facad2a0e9ab`.
  - Lock 2, with a 0.5% partner markup of 0.01 USDC paid to the partner, is created in tx
    `0xcd00fd87bc9edff0371e717a58adc028919d38bbc67127a3a8ba356ce11df49d`.
- **Deployer balance.** About 3 USDC is left on testnet; top up from the faucet before more
  testnet runs.
- **Website.** The site still shows the v1.0 contracts and lock 1 records, which remain valid
  on-chain history.

## Review before Phase 3 (2026-12-02)

Three independent reviews (contracts; TypeScript, infra and CI; the apps) found no fund-loss
bug. What was fixed, and what needs a decision, is below.

### Fixed

| Problem                                                                                                          | Fix                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A 5% partner markup was rounded half-up to the cent, so about half of such quotes reverted `MarkupTooHigh`       | The markup is rounded up to the minor unit (the approved "at most 1 minor unit against the customer" rule; the cent rounding broke it) and clamped to LockManager's floor cap. The engine's markup now keeps all 8 decimals       |
| Fee at a 100 bps tier and deposit at 10% were rounded up past LockManager's floor caps, so those quotes reverted | Each amount is clamped to `floor(notional × cap / 10,000)` with the deployed caps (`ONCHAIN_CAPS`: fee 100, deposit 1,000, markup 500 bps). Two worked examples at the caps join the 20 (now 22, from the same Python generator)  |
| A 1-hour quote always reverted `InvalidTenor` on a 1-hour minimum: LockManager counts from the creation block    | A quote for `tenorSeconds` now matures that long after the quote's **expiry** (capped at 365 days from now) and is priced over the whole time to maturity. An exact `maturity` must be at least the minimum tenor after expiry    |
| Any `X-Api-Key` of 8+ characters was accepted, so rotating keys bypassed the per-key rate limit                  | Only keys whose SHA-256 is in `PRICING_API_KEY_HASHES` are accepted; none listed means none accepted. Local runs accept any key when the list is empty. `GET /quotes/:id` answers only the key that asked for the quote           |
| One price source (or a future-dated or non-positive price) was accepted                                          | Quotes need two sources, each with a positive price no more than 5 s in the future and no older than 60 s. The service refuses to start with a signing key and mock prices outside `local`                                        |
| Amounts under 10 minor units could be quoted but never locked (`ReserveTooSmall`)                                | Refused with a plain message                                                                                                                                                                                                      |
| `PUT /params` accepted any rate, buffer or volatility, and no `standard` tier                                    | Bounds that catch typos (rates ≤ 50%, k ≤ 5, σ ≤ 100%, venue fee ≤ 100 bps, slippage ≤ 500 bps, funding ≤ 2,000 bps a year), a required `standard` tier, typed `actor` and `reason`                                               |
| Server errors were logged whole; viem errors carry the RPC URL, which can hold a provider key                    | Only the short message is logged, with URLs removed                                                                                                                                                                               |
| `quote` and `pricing_param_version` blocked UPDATE and DELETE but not TRUNCATE                                   | Migration `20261202220000_append_only_truncate`, with a test over all three append-only tables                                                                                                                                    |
| zod 4.3.5 (GHSA-mrhx-c7xc-m3w5) and ws < 8.23 via viem (GHSA-37g9-w4hg-h9qr)                                     | zod 4.6.7; a `ws >=8.23.0` override. `pnpm audit --prod` is clean                                                                                                                                                                 |
| CI ran with the default token permissions                                                                        | `permissions: contents: read, attestations: read`                                                                                                                                                                                 |
| `quoteSchema` claimed every Types.sol field but had no markup, a UUID partner id and a day-count tenor           | Adds `partnerMarkup`, `onchainPartnerId` (bytes32) and `tenorSeconds`                                                                                                                                                             |
| `fees.defaultBps` allowed 1,000 bps; LockManager caps the fee at 100                                             | Bounded at 100                                                                                                                                                                                                                    |
| Stale or wrong lines in this file and the admin-powers audit                                                     | Corrected: the EURC float row (owed payouts), approvals and `distribute` arguments; ADMIN's power to grant OPERATOR to an EOA and to freeze LP claims; the grace rule; FeeRouter's stuck-token case; the LP cancel option (below) |

Tenor wording: the competitor-review decision says minTenor is 1 hour "on every network". The
deployed testnet LockManager keeps 10 minutes (Phase 1 decision 7) so end-to-end runs stay
short; the pricing engine quotes 1 hour to 365 days everywhere. Tenors above 365 days (up to 720) are the v2 phase, not today.

### Needs a decision (contract v1.2; resolved in v1.2, see Phase 3)

These change money flows or the lock lifecycle, and the contracts are not upgradeable, so each
needs approval and a redeploy:

1. **LP cancel keeps gains.** `cancelWithdrawal` returns every queued share, so a mature request
   is a free early-exit option that still earns. Proposed: a cancel returns only the shares
   worth the value at request; the rest is burned to the remaining LPs.
2. **Dust locks with no deposit.** `minDeposit` rounds down, so a 10–19 minor-unit lock needs
   no deposit. Proposed: round the minimum up and require a non-zero deposit.
3. **`PairOracleSet` leaves out `invert` and `maxStaleness`**, so an indexer cannot mirror them.
4. **The pool's fee share uses a direct transfer**; the pull path would keep `createLock` working
   if USDC ever blocked the pool.

## Phase 3: Hedging and risk engine (2026-12-02)

### Decisions approved

All eight from [phase-3-plan.md](phase-3-plan.md), as recommended:

| #   | Decision      | Choice                                                                                                                                                                     |
| --- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Venues        | Two mock venues in Phase 3, no real adapter. Next real adapter once access is confirmed: StableFX as inventory rebalancer, then a perp venue when one lists EUR/USD on Arc |
| D2  | Margin source | Testnet: a TREASURY-funded hedge wallet. Mainnet: a capped `HedgeVault` drawing from the pool, in contract v1.2                                                            |
| D3  | Thresholds    | The brief's: rebalance over $5K; margin 25–40%; hard at $25K unhedged for 2 min, margin < 15%, both feeds stale, venue unreachable 60 s, daily loss > 1% of the pool       |
| D4  | Soft breach   | k × 2 while a soft breach is open, as a versioned params change by `risk-monitor`; reverts 15 minutes after the last soft breach clears                                    |
| D5  | Alerts        | Email + Slack incoming webhook; hard breaches mention an on-call group. No paid paging service                                                                             |
| D6  | Hedge P&L     | Each day's hedge result, funding and venue fees allocated to open locks pro rata to notional × time open that day                                                          |
| D7  | Contract v1.2 | Review items plus `HedgeVault`, one redeploy, after the mock engine works                                                                                                  |
| D8  | Unpause       | The monitor pauses; only ADMIN unpauses. A reconciliation mismatch pauses too                                                                                              |

### Engine choices made while building (no approval needed; recorded for review)

| Choice                      | What and why                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Working margin per venue    | Each venue keeps at least `hedging.minVenueMarginUsdcMinor` ($100K, enough for $1M of hedge at a 10% initial margin), with the 25/32.5/40% band scaled around it. Without it a flat venue was swept to zero, then refused every hedge order, and with no position the margin manager never topped it up again: a deadlock found by the month simulation                  |
| Reduce open positions first | The router fills a trade first on venues where it reduces an open position, then routes the rest by cost. Routing by cost alone put buys and sells on different venues; over the simulated month the two venues drifted into large opposite positions, gross margin grew to the wallet's limit and top-ups failed. With this rule margin transfers fell from 4,831 to 10 |
| Lock marks round against us | `lockMark` values EURC we owe rounded up and EURC we receive rounded down, so the daily-loss rule never sees a figure better than the truth                                                                                                                                                                                                                              |
| Buffer cool-down            | Counts 15 minutes from when the last risk event clears (D4's wording), not from the last tick it was open                                                                                                                                                                                                                                                                |
| Reconciliation events       | Stay open until a person reviews them; the risk monitor neither adopts nor closes them                                                                                                                                                                                                                                                                                   |
| Monitor restarts            | On start the monitor adopts events left open, so a restart does not open duplicates or lose the buffer state                                                                                                                                                                                                                                                             |
| Pause failure               | If the pause transaction fails, the alert and page still go out, then the tick reports the failure                                                                                                                                                                                                                                                                       |
| Daily-loss mark             | Locks are marked at venue mid, at spot (forward points over the remaining tenor left out); the error is far below the 0.5% and 1% limits it is checked against                                                                                                                                                                                                           |

### Built in Phase 3 (2026-12-02)

| Choice                               | What and why                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One engine package                   | `@certa/hedging` holds the engine (exposure, router, hedger, margin, P&L, ledger, risk monitor, reconciliation, indexer, chain access, Postgres stores). The services only wire it to queues, timers and keys, so the tests and the local-chain acceptance run the same code as the services                                                                                                                                                                           |
| Risk loop placement with mock venues | A mock venue's state lives in process memory, so while venues are mocks the hedger process runs the risk loop too (`RISK_IN_PROCESS`, on by default). The risk service runs the loop and the daily reconciliation on its own once venues are real                                                                                                                                                                                                                      |
| Mock venues model initial margin     | `MockVenue` now refuses (status `failed`) an order that grows the position past initial margin, as a real venue would. Before, it filled the order and liquidated it at once, which left our fills disagreeing with the venue; the local-chain acceptance caught it. Three adapter tests now fund their venue first; their assertions are unchanged apart from the margin figure in one                                                                                |
| Margin before hedging                | Each sweep runs the margin manager before rebalancing, so a flat venue has margin before the first hedge order                                                                                                                                                                                                                                                                                                                                                         |
| Funding in quotes                    | **Approved 2026-12-02.** Pricing now reads the venue's funding rate (the Phase 2 approval: "funding is wired with a venue in Phase 3"). A sell_base lock's hedge is short USDC and pays funding when shorts pay; a buy_base hedge is long. Only a cost is charged: when the hedge would receive funding the quote uses 0, because funding can turn over a lock's life. With the mock venue (−1.5%/year) a 30-day sell_base quote now carries about 12.3 bps of funding |
| Indexer head                         | Read uncached (viem otherwise reuses a block number for 4 s and the indexer stops short)                                                                                                                                                                                                                                                                                                                                                                               |
| Pause gas                            | The pause transaction pays at least twice Arc's 20 gwei minimum, so it is never dropped for a low fee                                                                                                                                                                                                                                                                                                                                                                  |
| Reconciliation trigger               | Daily at the UTC day change, plus on demand as a `reconcile` job on the `risk` queue                                                                                                                                                                                                                                                                                                                                                                                   |
| Real venues                          | Not built (D1). `wireEngine` refuses to start with a real venue until its margin deposit path exists (D2: TREASURY-funded wallet on testnet)                                                                                                                                                                                                                                                                                                                           |
| Arc blocklist on the fork            | The local chain forks Arc testnet and inherits its USDC blocklist, which blocks some of anvil's well-known accounts. The acceptance script gives customers fresh keys                                                                                                                                                                                                                                                                                                  |
| Local acceptance leaves no trace     | `chain:pause-and-settle` runs its database writes in one rolled-back transaction and reverts the chain to a snapshot, so it can run again                                                                                                                                                                                                                                                                                                                              |

### Contracts v1.2 (approved 2026-12-02)

Approved as proposed: HedgeVault with a 20% total cap and a 5% daily cap, HEDGER-only draws
to ADMIN-allowlisted venues, returns through `repay`, losses booked only when realised; plus
the four review fixes. One redeploy on Arc testnet.

| Item                        | What was built                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HedgeVault                  | HEDGER draws pool USDC straight from the pool to an allowlisted venue deposit address. Outstanding ≤ 20% of pool assets, gross draws ≤ 5% per UTC day (repaying does not free room the same day). ADMIN can change the caps up to a hard 50% total. `repay` is open to anyone and pulls USDC into the pool; above what is outstanding counts as profit                             |
| Pool accounting             | `totalAssets` = USDC held + `hedgeOutstanding`, so a draw does not move the share price. Draws and LP claims may only take USDC held and not reserved (`liquidFreeAssets`), so margin at venues is never claimed. Reserves are still checked against total assets (lock lifecycle unchanged)                                                                                       |
| Losses                      | Booked only when realised, by ADMIN (`recordLoss`, with a reference to the incident). Not automatic: an on-chain write-off from a hot key would let that key lower the share price at will                                                                                                                                                                                         |
| Draw pause                  | **Changed from the proposal; approved 2026-12-03.** The proposal said draws stop while paused. The risk monitor pauses new locks on a margin breach, and stopping draws then would block the top-up that fixes the breach. So the vault has its own pause (PAUSER or RISK pause, only ADMIN restarts) and RiskManager's new-locks pause does not stop draws. Repaying always works |
| Review fix 1: LP cancel     | A cancel returns only the shares worth the request's value at request time and burns the rest, when the price rose while queued; otherwise every share comes back                                                                                                                                                                                                                  |
| Review fix 2: dust locks    | The minimum deposit rounds up, so every lock carries a deposit. The pricing engine already rounds its deposit up, so quotes are unaffected                                                                                                                                                                                                                                         |
| Review fix 3: oracle event  | `PairOracleSet` carries both full sources (feed, invert, maxStaleness)                                                                                                                                                                                                                                                                                                             |
| Review fix 4: pool fee pull | The pool's fee share goes through the pull path: if USDC ever blocked the pool, `createLock` still works and the pool collects with `collectDeferred`                                                                                                                                                                                                                              |
| Tests                       | 147 contract tests, 100% line, statement, branch and function coverage. A new invariant drives draws, repays, losses and LP cancels alongside locks: total assets = held + outstanding, the cap holds at every draw, claims never take margin, and a cancel keeps no gain                                                                                                          |
| Engine                      | No change needed: the pool reader's `totalAssets` now includes margin at venues. A HedgeVault-backed margin source was added on 2026-12-03 (`HEDGE_MARGIN_SOURCE=vault`, see "Gaps closed before Phase 4"); the default is still the in-memory wallet (D2)                                                                                                                         |

#### v1.2 on Arc testnet (2026-12-02)

| Check                   | Result                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy                  | All contracts redeployed (v1.1 addresses are retired). LockManager `0x617F906e5Cbf1481af3Ac1c295672dB3e5E28FeD`, Settlement `0xE549BB68c122789c2951feD2c55AECAD8cFeeED4`, CertaPool `0x44c6bD222242c6a0bfF1a68f41d4534f8132E4Ab`, HedgeVault `0x636c008F47aed46550A4B2183ae33411c423371B`; the rest are in `packages/config/src/deployments.json` |
| End-to-end lock         | Lock 1, sell $1 for 0.918 EURC: created, settled at maturity, received exactly 918000 EURC minor units (settle tx `0xd8d65ed23e1efb9177585e9863e622d8a5e9946db737556b45f95e13338a8af3`). $1, not $5: the deployer had 2.6 testnet USDC                                                                                                            |
| Hedge margin round trip | `e2e:hedge`: allowlisted the deployer as a stand-in venue, drew 25075 minor units (the day's cap), share price and total assets unchanged, repaid, outstanding back to 0, stand-in removed from the allowlist (draw tx `0x61c0de5ca8f916e3151a0bc47d014f6c9144f7fed236923dceb73081f9fdb06d`)                                                      |
| Local chain acceptance  | `chain:pause-and-settle` on a fresh local v1.2 deploy: all 17 checks pass                                                                                                                                                                                                                                                                         |
| Blockscout verification | All ten contracts verified (finished 2026-12-03, one at a time with pauses: Blockscout's free API rate-limits)                                                                                                                                                                                                                                    |

## Gaps closed before Phase 4 (2026-12-03)

Bugs and gaps left from Phases 1–3, closed in one pass to bring testnet closer to production.
No fee, buffer, limit or lock-lifecycle change; nothing on mainnet.

| Item                           | What changed and why                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reconciliation covers reserves | Each lock's `reserve` is compared chain against mirror, and `CertaPool.reservedAssets` against the sum of active locks' reserves (on-chain and in the mirror). A difference is a hard mismatch like the others: pause, page, open an event                                                                                                                                                                            |
| Reconciliation review          | `POST /admin/reconciliation/:id/review` (bearer `ADMIN_API_TOKEN`, actor and a reason of at least 10 characters) marks the run reviewed, resolves its risk event and writes `audit_log`, in one transaction with the run row locked. Before, a reconciliation event could only be closed by editing the database. Review never unpauses (D8)                                                                          |
| Indexer covers every contract  | Settlement, RiskManager, CertaPool and HedgeVault events are recorded into `chain_event`, each from its own cursor, so payouts, pauses, LP flows and hedge draws have an on-chain trail in Postgres. LockManager admin events (KybSet, PairSet, ParamsSet) are recorded too. Only LockManager events change the lock mirror                                                                                           |
| ABI drift guard                | A test compares every hand-written engine ABI against `contracts/out`, and fails when a contract declares an event the indexer does not record. Before, a changed event would have been skipped silently                                                                                                                                                                                                              |
| RISK key required              | Outside `local`, the risk loop refuses to start without `RISK_PRIVATE_KEY` when contracts are deployed. Before, it started and could only page on a hard breach, not pause                                                                                                                                                                                                                                            |
| Local end-to-end               | `e2e.sh` with `NETWORK=local` signs with anvil's key 0 (or `LOCAL_DEPLOYER_PRIVATE_KEY`), never the testnet key from `.env`; gives that account 1,000 EURC on the fork (FiatToken balance slot 9); and mines a block first so the quote is not expired by anvil's clock                                                                                                                                               |
| Margin from the pool           | `VaultMarginSource` tops venues up with HEDGER draws through HedgeVault and returns margin with `repay` from the hedge wallet (approving the vault first). A top-up over `drawableNow` fails before any transaction and is alerted as a failed top-up. Opt-in with `HEDGE_MARGIN_SOURCE=vault`; the default stays the in-memory wallet because the testnet pool is tiny. Checked on the local chain: draw, repay, cap |
| Unbooked hedge loss alert      | New soft rule `unbooked_hedge_loss`: with the vault source, when the pool's outstanding hedge money exceeds the funded venues' equity by more than $1,000 for an hour. Losses stay booked only by ADMIN (`recordLoss`); the alert tells ADMIN the share price may be overstated. Like every soft breach it widens buffers (D4). Thresholds in `riskMonitor.unbookedLoss*`                                             |
| Non-owner database role        | Migration `20261203000000_app_role` adds a NOLOGIN `certa_app` role: SELECT, INSERT and UPDATE on all tables, no DELETE or TRUNCATE, no UPDATE on append-only tables, no access to migration history. Each environment creates its login with `packages/db/scripts/app-login.sql`. Services in `staging` and `production` refuse to start as the owner or a superuser. Migrations use `MIGRATE_DATABASE_URL`          |
| Empty keys count as unset      | `KEY=` in `.env` (as `.env.example` ships) reads as an empty string. The risk, hedge and pricer key fallbacks used `??`, so an empty value replaced the local anvil key and local services ran without a pause or signing key. They use `                                                                                                                                                                             |     | ` now |
| Docs                           | Audit assumptions 6 (hedge margin is pool money through HedgeVault) and 13 (cancel keeps no gain since v1.2) updated. Roadmap #12 (variation margin) and #23 (RFQ) moved to the v2 phase                                                                                                                                                                                                                              |

Tests: the engine and API suites pass as a `certa_app` login as well as the owner (the three
owner-only trigger tests aside), which proves the grants cover everything the code does.

## Phase 4: Core backend and public API (2026-12-03)

### Decisions approved

Approved as recommended in [phase-4-plan.md](phase-4-plan.md), 2026-12-03.

| #   | Topic                    | Decision                                                                                                                                                                                             |
| --- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Where `/v1` lives        | `services/api` serves all of `/v1`; the quote engine moves into `@certa/quoting`; `services/pricing` keeps parameter changes and becomes internal                                                    |
| P2  | Sandbox and live         | One environment per mode: `local`, `sandbox`, `staging` issue `sk_test_` only; `production` issues `sk_live_` only and stays locked. Rows carry `mode` too                                           |
| P3  | Lock execution           | `unsigned` (returns the customer's transactions) everywhere; `managed` (testnet wallet per customer, encrypted at rest) in sandbox only. Circle Wallets waits for approval                           |
| P4  | Session auth             | Email magic links, Postgres sessions behind an httpOnly cookie; organisations, members and roles (owner, admin, developer, viewer); audited `Certa-On-Behalf-Of` for platform admins                 |
| P5  | Customers and KYB        | Mock KYB and screening; on approval a COMPLIANCE key calls `setKyb`; the API refuses locks for customers who have not passed                                                                         |
| P6  | Early cancellation price | max(0, pool's loss unwinding at today's forward) + the unwind's hedge cost, same model and parameters as quotes; signed `CancelQuote` valid 30 s; never negative                                     |
| P7  | `deposit.low`            | Warning only: fires when mark-to-market against the customer passes 80% of the deposit, re-arms below 60%                                                                                            |
| P8  | Maturity                 | Keeper settles at maturity when the customer can pay, reminds 3 days and 1 day before, retries in the 48 h grace; after grace defaults automatically on testnet only (production: a person confirms) |
| P9  | Webhooks                 | `Certa-Signature: t=…,v1=…` (HMAC-SHA256 of `t.body`), 5-minute tolerance, per-endpoint secret with rotation, outbox in the same transaction, retries up to 24 h, replay, SSRF guard                 |
| P10 | OpenAPI                  | Hand-written OpenAPI 3.1 in `packages/api-spec`; requests validated against it; types generated; contract tests generated per operation                                                              |
| P11 | Rate limit               | 100 requests per second per key, bursts to 200; `429` with `Retry-After`                                                                                                                             |
| P12 | Strike modes             | Market forward only; settlement preview ships; custom strikes need their own pricing decision                                                                                                        |
| P13 | Client spread            | Default markup per partner (0–500 bps) with a per-quote override inside the cap; payout address set on FeeRouter by ADMIN                                                                            |
| P14 | Testnet liquidity        | $1 locks for the acceptance unless TREASURY funds the testnet pool from the Circle faucet                                                                                                            |

### Built in Phase 4 (2026-12-03, uncommitted)

- `packages/api-spec`: the OpenAPI 3.1 spec, generated types and request and response
  validators. Every operation documents 400 and 429; non-public ones 401 and 403; every POST
  409 and 422 (a spec test enforces it).
- `packages/platform`: auth (API keys, sessions, members), idempotency, the event outbox,
  webhook signing and delivery, KYB, the public Lock and Quote objects, and the link from
  mirrored chain locks to `/v1` locks.
- `packages/quoting`: the quote engine (moved from `services/pricing`), the early-cancellation
  price (P6) and mark-to-market (P7).
- `services/api`: all of `/v1`. `services/indexer` links chain events to `/v1` locks and queues
  their webhooks in the same transaction. `services/keeper` runs webhook delivery, KYB,
  `quote.expired`, `lock.maturing`, `deposit.low`, settlement and defaults, and the idempotency
  sweep.

### Choices made while building (no approval needed; recorded for review)

- **Field names are camelCase** in the API, matching the TypeScript and the existing pricing
  service.
- **No foreign keys** in the new tables, as in the existing schema; every reference is
  checked in code, inside the transaction that writes it.
- **`CERTA_ENCRYPTION_KEY`** encrypts webhook secrets and managed-wallet keys at rest
  (AES-256-GCM). Required outside local; local falls back to a fixed development key.
- **One-time secrets are never stored in idempotent replays.** A replayed `POST /v1/api-keys`
  or `POST /v1/webhooks` returns the object without its secret.
- **Error codes added** to the spec: `PARTNER_NOT_ACTIVE`, `WALLET_SCREENING_FAILED`,
  `TRANSACTION_FAILED` and `UNAVAILABLE` (503, when quotes or the chain are not configured).
- **Mock KYB is stateless.** The case id carries the decision time and outcome, so the API
  and the keeper agree without shared memory and across restarts.
  `CERTA_MOCK_KYB_DELAY_SECONDS` (API only) shortens the default 5 minutes for local runs.
- **A customer is approved only after `setKyb` has gone through on LockManager.** The keeper
  calls it first, then marks the customer and sends `customer.kyb_updated`, so an approved
  customer can always lock.
- **`api_lock` copies the maturity and notional** from the quote, for filters, limits and the
  keeper's jobs without a join.
- **`quote.expired` is sent only for an accepted quote that never reached the chain**: a
  `/v1` lock still pending 2 minutes after its quote expired, after checking LockManager's
  nonce. Quotes nobody accepted expire silently (sending one event per unused quote would
  flood partners). The quote then reads `expired`, not `used`.
- **Limits** (`GET /v1/limits`) come from config plus the indexer's mirror, not a chain call.
- **Webhooks:** plain HTTP and private addresses only on local; during a 24-hour rotation
  window both secrets sign; deliveries to a disabled endpoint end as `cancelled`; a replay's
  24-hour window counts from the replay; the per-endpoint concurrency cap applies per worker
  pass.
- **Quotes run outside the idempotency transaction.** The quote engine waits on the chain,
  the price feeds and Redis; holding a pooled database connection meanwhile exhausted the
  pool under load (500s at 50 quotes a second). A quote repeated after a crash is harmless;
  locks still run in one transaction with their idempotency record.
- **A quote reads the feeds, the chain's risk check and the venue together**, not one after
  the other: on Arc testnet each chain read takes 200–500 ms from here, so three in a row would
  break the 500 ms p95 target on its own. Refusals keep their order (a stale price, then a
  limit, then the venue).
- **`lock.maturing`** sends one event per crossed notice; a lock first seen inside both the
  3-day and 1-day windows gets one event, not two. **`deposit.low`** data is the Lock object,
  as for the other lock events.
- **Settlement at maturity covers every mirrored lock**, `/v1` or not. The keeper simulates
  `settle` first, so a customer without the approval or the balance costs no gas, and once
  the lock's grace has passed by the chain's clock tries `settle` once more before defaulting.
- **`api_lock` list columns default to an empty list** (migration
  `20261203030000_api_lock_list_defaults`): the keeper compares them, and NULL never compares
  equal.

### Approved while building (2026-12-03)

- **Per-customer quote cap.** `/v1` counts the 30-quotes-a-minute cap per customer of an
  organisation (one partner key serves many customers); the pricing service's own routes still
  count per key.
- **Early-cancellation judgement calls**: no fee, buffer or funding on a cancel; the loss is not
  discounted to today (overstates it by about r_USD × time left, in the pool's favour); the loss
  and the unwind cost are each rounded up separately; the loss is measured at the mid forward.

## Phase 5: Developer experience (2026-12-03)

### Decisions approved

Approved 2026-12-03 as recommended in `docs/phase-5-plan.md` (X1–X17), with one change:

- **X1 hosting:** the sandbox runs on the VPS we already have (Alpha VPS), deployed with
  Coolify. No new hosting, and nothing is bought: no paid service, domain or plan without a
  further go.
- **X13 publishing:** still needs an explicit go before anything reaches npm or PyPI.

### Build choices (2026-12-03)

Made while building Phase 5, inside the approved decisions. Each can be changed later.

- **Sandbox sign-up without email (X5).** `POST /v1/sandbox/signup` returns the key at once,
  with no magic link: sending email needs a provider, and nothing is bought. The limit of 5
  sign-ups an hour per IP stays (in memory per API process). The email is stored, not verified.
- **Customer tokens are tied to one origin (X9).** The partner's server names the origin when
  it creates the token, and the API checks the browser's `Origin` against it, instead of a
  list of allowed origins per organisation. Same protection, no new settings screen.
- **Quote expiry is a scenario row.** `POST /v1/sandbox/quotes/{id}/expire` writes a
  `sandbox_scenario` row that the API reads, because the quote table is append-only.
- **`wallets` is optional when creating a customer** (default `[]`), so a sandbox customer
  can have only a managed wallet. The API still refuses a customer with neither.
- **Sandbox KYB decides after 5 seconds** (`CERTA_MOCK_KYB_DELAY_SECONDS` defaults to 5 in
  sandbox).
- **The faucet sends EURC only when it has some.** USDC is required (else `FAUCET_EMPTY`);
  EURC is skipped when the faucet wallet holds none.
- **Docs site in `sites/docs`, not `apps/docs` (X2).** Someone else is editing `apps/*`, and
  their agreement was not given, so the docs site is the plan's fallback: same stack
  (Next.js, Tailwind, `@certa/ui`). Moving it into `apps/docs` later is a copy.
- **Error docs live in the spec.** `Error.code` carries `x-enumDescriptions` and
  `x-http-status`; the errors page and the API reference both read them, and a spec test keeps
  them complete.
- **The API reference never uses Scalar's hosted proxy or AI agent.** "Try it" calls the
  sandbox API straight from the reader's browser (the API allows the docs origin), so the
  reader's key goes nowhere else. Scalar's default sends non-local requests through
  `proxy.scalar.com`; we set `proxyUrl: ""`.
- **One database per deployment.** Lock ids restart at 1 in every LockManager, and the
  mirror, ledger and hedging key locks by chain and id. The sandbox deployment therefore has its
  own database and Redis, and the indexer refuses to start on a database that already mirrors
  another LockManager's locks (found when the sandbox stack ran on the main local database).
- **The SDKs do not sleep through long waits.** A `Retry-After` over 60 seconds (the faucet's
  once a day) is returned to the caller as the error instead of retried.
- **SDK request types make fields with defaults optional** (`openapi-typescript
--default-non-nullable=false` for `@certa/sdk`).
- **Samples are a workspace package** (`docs/samples`), so they build against `@certa/sdk`
  and are type-checked; `scripts/run-samples.sh` runs all three on a fresh sandbox stack in CI.

### Approved while building (Phase 5)

- **Mock prices in the hosted sandbox** (approved by the user, 2026-12-03). The real
  price-feed adapter is still a stub, so the hosted sandbox quotes on the mock feeds. The
  rule is `mockPricesAllowed` in `@certa/config`: local runs, or `CERTA_ENV=sandbox` with
  `CERTA_DEPLOYMENT=sandbox` on Arc testnet (5042002). Staging, production, the main
  deployment and mainnet still refuse to sign quotes on mock feeds, in the API and in the
  pricing service. Test tokens only, so a scripted price carries no value.
- **The keeper keeps the on-chain stand-in feeds in step.** Under the same rule, the keeper's
  `feeds` job (every `KEEPER_FEED_INTERVAL_S`, default 60 s) reads the mid the quoting engine
  uses and pushes it, in 8 decimals rounded half up, to `PriceFeedPrimary` and
  `PriceFeedSecondary` as FEEDER (`FEEDER_PRIVATE_KEY`). It pushes both together when either
  is 20 minutes old (a third of OracleAdapter's 1-hour staleness limit) or 5 bps away from the
  mock price (inside the oracle's 15 bps feed agreement and LockManager's 300 bps quote
  check). A real feed adapter still needs approval before it replaces this.

## Gaps closed before Phase 6 (2026-12-03)

A review of Phases 1–5 (contracts, engine, API, keeper, SDKs, widget, docs, deploy) before
planning Phase 6. No contract, fee, buffer, limit or lock-lifecycle change; nothing on mainnet.
The contracts review found no fund-loss, access-control or rounding defect. Uncommitted.

| Item                             | What changed and why                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A failed pause was never retried | The risk monitor set an event's id before sending the pause, so after one failed pause transaction every later tick skipped it and new locks stayed open for the whole hard breach. A failed pause is now tried again every tick until it goes through or the condition clears. Events adopted after a restart are not re-paused: ADMIN may have unpaused on purpose (D8) |
| Reconciliation raced the indexer | The chain was read at the latest block while the mirror trails by the confirmations and a poll, so a lock created or settled just before the daily run was a hard mismatch and paused new locks. The chain is now read at the LockManager indexer cursor's block, with the mirror read between two equal cursor reads                                                     |
| Buffer widening after a restart  | `PrismaBufferControl.resume()` was never called, so after a restart a widened k was never restored (D4 says 15 minutes after) and a new soft breach widened it a second time. The control adopts an earlier widening on first use. The params version and its audit row are now one transaction                                                                           |
| Indexer covers every contract    | FeeRouter (fees, partner markups, deferred payments), CollateralEscrow (deposit releases) and OracleAdapter (`PairOracleSet`) are recorded into `chain_event`. The ABI drift test now checks every streamed contract                                                                                                                                                      |
| Webhook SSRF guard               | `[::ffff:169.254.169.254]` (which Node rewrites to `::ffff:a9fe:a9fe`) passed as public. IPv4-mapped and -translated addresses are checked as the IPv4 inside; `::/96`, 6to4, NAT64 and Teredo ranges are refused outright                                                                                                                                                |
| Customer tokens and markup       | A `ct_` token could send `markupBps: 0` (skipping the partner's markup) or its own `receiver`. Both now get 403 `FORBIDDEN`; the organisation's default markup applies and the payout goes to the customer's wallet                                                                                                                                                       |
| Client IP behind a proxy         | `API_TRUST_PROXY` (unset: none; a comma list of IPs or CIDRs, or `loopback`, `linklocal`, `uniquelocal`; `true`, `*` and hop counts refused). Without it every caller behind Coolify shared one IP: 5 sandbox sign-ups an hour for everyone, and one unauthenticated rate-limit bucket                                                                                    |
| `Retry-After` on every 429 (P11) | The per-customer quote cap now sends it                                                                                                                                                                                                                                                                                                                                   |
| Secrets in logs                  | `safeError` (`@certa/platform`) logs viem's short message with every URL replaced by `<url>`; the API and keeper use it. An RPC URL can carry a provider key                                                                                                                                                                                                              |
| KYB sync                         | One case that throws no longer stops every later case; failures come back as `failed`                                                                                                                                                                                                                                                                                     |
| Customer token audit             | Creating a token writes `customer_token.created` to `audit_log` (never the token)                                                                                                                                                                                                                                                                                         |
| Keeper paging                    | Settlement at maturity tried only the first 200 matured locks, and locks waiting for a person in production stayed first for ever. Each pass now continues where the last stopped and wraps round; waiting locks are rechecked hourly. `lock.maturing` and `deposit.low` page through every lock, not the first 500                                                       |
| Keeper intervals                 | An empty `KEEPER_*_INTERVAL_S` read as 0 ms; empty now means the default, and anything not positive stops the keeper at start                                                                                                                                                                                                                                             |
| SDKs                             | Both retry `409 IDEMPOTENCY_KEY_IN_USE` with the same key; a replayed create without its one-time secret throws `SECRET_NOT_REPLAYED` instead of returning an object without it; Python imports on 3.13+ (CI runs 3.9, 3.12, 3.13); Python webhook checks return false on non-ASCII input; TS needs Node 20 and no longer relies on `URLSearchParams.size`                |
| Widget                           | The locked state shows the guaranteed amount with its currency                                                                                                                                                                                                                                                                                                            |
| Docs and samples                 | The TS Quickstart runs as `quickstart.mts` (top-level await); the faucet's once-a-day limit is explained; the payroll planner's fee column includes the partner markup like its total; `packages/sdk` has a README                                                                                                                                                        |
| Hosted sandbox                   | The hedger had no `RISK_PRIVATE_KEY` and would crash-loop (with mock venues it runs the risk loop). Added to `deploy/compose.sandbox.yml` and the README. `.env.example` gains the Phase 5 variables and `API_TRUST_PROXY`                                                                                                                                                |
| Flaky test                       | The quote engine's "reads together" test used a 140 ms wall-clock bound and failed when every suite ran at once. It now counts reads in flight                                                                                                                                                                                                                            |
| Docs                             | Phase 1 decision 2 now says the fee is capped at 1% (`setParams` refuses over 10%); the audit notes mark the Postgres-owner issue fixed                                                                                                                                                                                                                                   |

### Still open (proposed, not built)

Nine rows were closed on 2026-12-03; see "Discrepancies closed after the Phase 6 build" and
"Your decisions on the open items" below.

| Item                                               | Why it is not fixed yet                                                                         | Proposed            |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------- |
| Reconciliation compares fewer fields than it could | Maturity, deposit, customer, receiver, escrow totals and per-customer exposure are not compared | With the item above |

## Phase 6: Marketing website (2026-12-03)

### Decisions approved

Approved 2026-12-03 as recommended in [phase-6-plan.md](phase-6-plan.md) (W1–W14). In short:
build on the uncommitted `apps/web` redesign once its author agrees, after fixing its wrong
claims (W1); keep the competitor-review headline with the brief's subline (W2); the brief's
three paths as the hero's actions, "Lock your runway" opening a waitlist until Phase 7 (W3); a
site server route calling the sandbox `/v1/rates` with a server-only `sk_test_` key and a
labelled fallback (W4, W5); the brief's routes (W6); only approved prices, no volume tiers (W7);
`POST /v1/site/interest` for waitlists and demo requests, no email sent (W8); a booking link
from config (W9); self-hosted Umami on the Alpha VPS (W10); legal, security and compliance pages
as structure marked "Draft: for counsel" (W11); two MDX blog posts published only after you
approve the text (W12); English only, ready for more locales (W13); hosted with Coolify on the
Alpha VPS, no domain bought, status link hidden until X16 (W14).

### One design system for the site and every app (2026-12-03)

The site's look from `ed44063` (near-black field, white ink, hairline borders, a white pill as
the only accent, Geist and Geist Mono, tabular figures) now lives in `@certa/ui/styles.css`, so
the site, Runway Lock, Pool, Partners, Admin and both docs apps share one source. The teal
accent and the light theme are gone: apps are dark only, like the site.

- **Tokens:** `paper`, `surface`, `surface-2/3`, `ink`, `ink-muted`, `ink-dim`, `line`,
  `line-strong`; the accent scale is tints of white, with `accent-ink` for text on the pill.
  Status colours stay, for badges and alerts only.
- **Shared classes:** `fyn-wrap`, `fyn-h1`, `fyn-h2`, `fyn-card`, `fyn-pill-light`,
  `fyn-pill-dark`, `fyn-link-underline`, the entrance motion and an `eyebrow` utility. The site's
  stylesheet keeps only its own motion (charts, reveals, module motifs).
- **Components:** Button, Badge, Table and Input restyled to match; new `BrandMark`, `Wordmark`,
  `AppHeader`, `AppFooter` and `LockSummary`. `LockSummary` requires the fee, deposit,
  settlement date and counterparty beside the rate (the brief's rule).
- **App shells** (runway, pool, partners, admin) restyled. Figures are labelled examples or come
  from approved config (0.30% fee, 5% deposit, risk limits); counterparty "<name> (testnet)".
  The Scalar reference on the docs site is forced dark with the same colours.

### Website offers built into the apps (2026-12-03)

You confirmed every claim on the website is yours and asked for each offer to exist in the apps.
Four stay website-only by your choice: Spot & Target strikes, volume fee tiers, pool treasury
yield and hedging on Circle StableFX. Everything else is built on the sandbox (Arc testnet).

| Item                | What changed                                                                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-lock max        | **$100,000** (was $50,000), your decision. `risk.maxPerLockUsdcMinor` in `@certa/config` and `DeployCerta.s.sol`. Live on Arc testnet: `SetLimits.s.sol` set it on RiskManager `0xBD74…8bBa` in tx `0xf8df7848…ad2fbe` (block 75348317); read back as 100,000 USDC                                       |
| Waitlists and demos | W8 built: `POST /v1/site/interest` (public, every mode, 10 an hour per address, needs an Idempotency-Key like every POST), table `site_interest` (no IP stored; `certa_app` may insert and read, not update), read through `GET /admin/site-interest`                                                    |
| Runway Lock app     | Sign in with a sandbox key or create a sandbox account; locks from 1 hour to 365 days at an exact date and hour or presets, with the weekend bridge; payment schedules (one lock per date, retry-safe idempotency keys); exposure map; mark-to-market and early exit; sandbox faucet, advance and settle |
| Partners dashboard  | Overview with markup earned; customers, KYB and customer tokens with the Lock-button snippet; quotes with 0–5% markup; locks; webhooks (secret shown once, rotate, delete); events with replay. API-key management waits for session sign-in (keys cannot mint keys)                                     |
| Pool app            | Live on-chain pool figures and limits; deposit (exact approve), withdrawal request, claim, partial claim and cancel from an injected wallet; mainnet waitlist. No yield claimed                                                                                                                          |
| Admin console       | Operator signs in with `ADMIN_API_TOKEN`; reconciliation review with a required note (never unpauses); waitlist and demo requests with paging and a CSV export guarded against formula injection                                                                                                         |
| Docs                | `apps/docs` examples rewritten from `openapi.yaml` and checked by a test; new guides on weekend and intraday locks, payment schedules and early exit; changelog 0.2.0                                                                                                                                    |

Gaps found while building: the early-exit price and the missing lock label are fixed below;
still open: the sandbox faucet (25 USDC a day) funds only small managed locks; long schedules can
outlive their 30 s quotes and are requoted; the apps sign in with a sandbox key because
magic-link email has no sender yet.

### Discrepancies closed after the Phase 6 build (2026-12-03)

The six "Still open" rows from before Phase 6 that had a proposed fix, the gaps found while
building the apps, and two CI failures. No contract, fee or buffer change.

| Item                            | What changed                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Early exit priced again (new)   | `POST /v1/locks/{id}/cancel` takes `maxCost`: send the previewed cost and the call is refused with `422 PRICE_MOVED` (`detail.cost` has the new cost) if it went up. Runway Lock sends it and shows the new price                                                                |
| Lock reference (new)            | Locks take an optional `reference` (your invoice or schedule label, up to 100 characters) and `GET /v1/locks?reference=` filters on it. Runway Lock keeps schedule labels; Partners shows it                                                                                     |
| Sandbox partner activation      | `POST /v1/sandbox/partner/activate` calls `FeeRouter.setPartner` so markups work, and sign-up tries it once. It works only where the API holds FeeRouter's admin key: a local run of the sandbox contracts. The hosted sandbox answers 422 and partners quote with `markupBps` 0 |
| Webhooks in the spec            | `openapi.yaml` has a `webhooks:` section (8 events) with the `Certa-Signature` header; the TS SDK types are generated from it                                                                                                                                                    |
| Spec error descriptions         | The three wordings now match the code, checked by a test. A customer token from the wrong origin stays `401` (the docs said 403)                                                                                                                                                 |
| On-behalf-of reads audited (P4) | Reads made with `On-Behalf-Of` write an audit row naming the acting key or member; `startKyb` records who asked, not only the customer                                                                                                                                           |
| P&L day survives restarts       | Table `pnl_day` stores each day's start and a close checkpoint. A restart within the day carries on; across midnight the new day starts from the stored close, so a loss while the process was down counts today. Kept in Phase 6 rather than Phase 8                            |
| Config vs chain                 | The risk worker compares the config's risk limits, pool utilisation, reserve, withdrawal notice and feed staleness with the deployed contracts at start and hourly: one soft risk event per field that differs (never a pause), shown in `/health`                               |
| Guide snippets run in CI (X14)  | Every guide snippet is a file under `sites/docs/samples/guides` that typechecks (TS) or compiles (Python) in CI; the guide pages read the files                                                                                                                                  |
| Widget focus on re-quote        | The widget updates its shadow DOM in place, so focus stays on "Lock rate" through each re-quote; an axe and keyboard test covers it                                                                                                                                              |
| Client address from the apps    | The site and Pool forward the caller's address in `X-Forwarded-For`; the API reads it only from addresses in `API_TRUST_PROXY`, so app servers no longer share one rate limit                                                                                                    |
| Flaky audit test                | `packages/hedging/src/prisma.test.ts` read "the latest" audit row, but rows written in one transaction share `created_at`; it now looks rows up by their params version                                                                                                          |
| Phase 5 CI                      | The Phase 5 site imported `BrandMark` and the shared site classes from Phase 6's `@certa/ui`; the Phase 5 branch now defines them in the web app                                                                                                                                 |

API changelog: `reference` on locks and the `reference` list filter, `maxCost` and `PRICE_MOVED`
on cancel, `POST /v1/sandbox/partner/activate`, and the `webhooks:` section. All additive.

### Your decisions on the open items (2026-12-03)

| Item                            | Your decision                               | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reconciliation with mock venues | Run it without the venue check              | The hedger (which holds the mock venues) runs it daily after UTC midnight: chain vs mirror, exposure and pool reserves. The venue-vs-fills check is skipped while venues are mocks (`checked.venues` is 0). A mismatch still opens a hard event and pauses. The risk worker runs it as before with real venues; both share `dailyReconciliation`                                                                                                                             |
| Sandbox routes outside sandbox  | Keep the code if right; make the docs match | Confirmed: every `/v1/sandbox` route answers `422 NOT_AVAILABLE_IN_MODE` outside the sandbox, now tested route by route. 422 is right: the route exists and the environment refuses, the same code the API uses for other mode limits. The Phase 5 plan, spec, guide and both SDKs now say 422, never 404                                                                                                                                                                    |
| Magic-link email                | Use Google sign-in instead                  | See "Google sign-in" below. No email sender is needed                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Faucet                          | You add testnet USDC; keep consumption low  | 15 test USDC per grant (was 25 USDC and 25 EURC), EURC only on request (`eurc: true`), and at most 300 USDC a day across all organisations (`503 FAUCET_EMPTY` with `Retry-After` past it). All three can be changed in the hosted sandbox's env. The Quickstart (a 10 USDC lock) still fits in one grant                                                                                                                                                                    |
| Markups in the hosted sandbox   | Make it work, at no cost                    | `SANDBOX_PARTNER_ADMIN_PRIVATE_KEY` holds FeeRouter's admin role on the sandbox contracts only (granted by `DeploySandbox` from `SANDBOX_PARTNER_ADMIN`, or `GrantSandboxPartnerAdmin.s.sol` for an existing deployment). Activation is then automatic at sign-up and from Partners. Test gas only; never on the main deployment                                                                                                                                             |
| Phase 5 acceptance 1 and 4      | Accepted                                    | The timed Quickstart is accepted. Publishing 0.1.0: `.github/workflows/release.yml` publishes `@certa/sdk`, `@certa/widget` and `certa` on a `v*` tag that matches every version. It needs, from you: an npm automation token as `NPM_TOKEN` and ownership of the `@certa` npm scope (the name exists on npm; if it is not yours, the fallback is `@certa-fx/*`), and a PyPI trusted publisher for `certa` (environment `pypi`). Nothing is published until you push the tag |
| Local database                  | Reset as needed                             | Reset so the indexer mirrors the current local contracts                                                                                                                                                                                                                                                                                                                                                                                                                     |
| W6, W10, W12, W13               | Build them                                  | See "Website routes, blog, analytics and locales" below                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Google sign-in (2026-12-03)

| Item                      | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in for the apps (P4) | Google replaces the magic-link email, so no email sender is needed (free OAuth client, no paid service). `POST /v1/auth/google` takes the ID token from the app's server-side code flow (PKCE, `state` cookie), checks Google's RS256 signature (cached JWKS), issuer, audience (`GOOGLE_CLIENT_IDS`), expiry and `email_verified`, then finds or creates the user by lower-cased email and answers like `POST /v1/auth/session`. Runway and Partners show "Continue with Google" when `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set; sandbox-key sign-in stays. Partners manages API keys for Google-signed-in owners and admins. The magic-link routes and code stay, unused |

### Website routes, blog, analytics and locales (2026-12-03)

W6, W10, W12 and W13, built from the site's existing copy and config only; no new claims.

| Item            | What changed                                                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes (W6)     | `/crypto-companies` (was `/hedging`) and `/platforms` (was `/treasury`), content unchanged, with permanent redirects from the old paths; new `/agencies`, `/pool` (risk limits from config, waitlist link, no yield claim), `/security` (every section "Draft — for counsel"), `/blog`; a sitemap; header and footer link every route |
| Locales (W13)   | English only: `apps/web/messages/en.ts` for shared strings, `lang` from the locale, a switcher that renders nothing until a second locale exists                                                                                                                                                                                      |
| Blog (W12)      | MDX (`@next/mdx`). Two drafts from decisions.md, "Why stablecoin businesses need FX certainty" and "How Certa hedges your lock", in `apps/web/content/blog`. **Waiting for your approval**: drafts are not listed, 404 and stay out of the sitemap until `published: true` in `content/blog/posts.ts`                                 |
| Analytics (W10) | Umami 3.5.1 self-hosted (`deploy/compose.analytics.yml`), loaded only when `NEXT_PUBLIC_UMAMI_SRC` and `NEXT_PUBLIC_UMAMI_WEBSITE_ID` are set, honouring Do Not Track. Events: `calculator_used`, `cta_clicked` (which CTA), `signup_started`, `sandbox_key_created`; none carries an email, company or key                           |

## Review of Phases 1–6 (2026-12-04)

A full review of contracts, engine, workers, API, apps, SDKs, docs, deploy and CI. The contracts
review again found no fund-loss, access-control or rounding defect. No contract, fee, buffer,
limit or lock-lifecycle change; nothing deployed or published. Uncommitted.

### Bugs fixed

| Area                     | What was wrong, and the fix                                                                                                                                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI (PR #9)               | `@certa/db`'s `test` and `build` both ran `prisma generate` at once, so `tsc` read a half-written folder. Only `build` generates; `test`, `lint` and `typecheck` wait for it (`packages/db/turbo.json`)                                                                                                              |
| Open redirect (security) | `?next=/%09/evil.com` passed the apps' check and the Google callback sent the user to evil.com. Runway, Partners and Admin now refuse control characters and backslashes (raw or encoded), resolve against a throwaway origin, require the same origin and refuse a `//` path                                        |
| Webhook delivery         | One slow-drip receiver could hang delivery for every organisation (the timeout was an idle timeout) and let leases expire into double sends. One hard deadline now covers the whole exchange, and at most 64 KB of the answer is read                                                                                |
| Faucet and managed locks | The chain send happened inside the idempotent database transaction, so a failed commit after the send let a retry send again. The faucet commits its grant before sending; a managed lock checks the quote's nonce before sending again and leaves the row for the indexer to link                                   |
| Reconciliation pause     | A pause a run could not send was never retried (the risk monitor leaves reconciliation events alone). The daily scheduler retries it every minute until it goes through                                                                                                                                              |
| Missed daily run         | A hedger down or restarted across UTC midnight skipped that day's reconciliation. At start it runs at once when today has no stored run                                                                                                                                                                              |
| On-demand reconciliation | Approved in Phase 3 but nothing could trigger it, and with mock venues the risk worker threw. `POST /admin/reconciliation/run` (admin token) queues it; the risk worker forwards it to the hedger while venues are mocks; the Admin console has "Run reconciliation now"                                             |
| Buffer after restart     | A restart inside the 15-minute cool-down left k widened for good, and a failed restore write was forgotten. The monitor checks for a widening at start and restores it after the cool-down; the widening is forgotten only once the restore is written                                                               |
| Hedge sweeps overlapped  | A sweep slower than 10 s (vault draws wait for receipts) overlapped the next, which could draw margin twice. Sweeps and snapshots never overlap                                                                                                                                                                      |
| Ledger day lost          | If posting a finished day's ledger failed, that day was never posted (the new day was already stored) and the risk rules skipped that tick. The day is kept and retried every tick; the rules run regardless                                                                                                         |
| Indexer env              | `INDEXER_CONFIRMATIONS=` (as `.env.example` ships it) meant 0 confirmations; an empty `INDEXER_BATCH_BLOCKS` looped forever. Empty now means the default; bad values stop the indexer at start                                                                                                                       |
| Quote expiry paging      | Only the first 200 pending locks were looked at, so stuck rows hid expired ones. Every pending lock is paged through                                                                                                                                                                                                 |
| Magic link               | Still public while unused, and the mock email outbox grew without limit. The routes answer 503 `UNAVAILABLE` unless `CERTA_MAGIC_LINK=1`; the outbox keeps the last 100                                                                                                                                              |
| On-behalf-of writes      | Quotes and quote expiry made with `On-Behalf-Of` wrote no audit row. Every such POST is audited exactly once, refusals included                                                                                                                                                                                      |
| Customer tokens          | The origin was compared verbatim (`https://Shop.example.com:443` never matched the browser's); a token outlived the revoked key that made it. Origins are normalised; a revoked key's tokens are refused                                                                                                             |
| Per-IP limits            | An IPv6 client rotated freely inside its /64, and the sign-up limiter never pruned. Addresses are keyed by /64 (IPv4-mapped by the IPv4); the limiter prunes                                                                                                                                                         |
| Admin review             | A non-UUID run id answered 500. It answers 404                                                                                                                                                                                                                                                                       |
| Pool waitlist            | A new idempotency key per call recorded a retry twice, and the page promised an email nothing sends. One key per submission; the copy says the request is saved                                                                                                                                                      |
| Site and apps            | "Our desk will reply within one business day" (unagreed) removed; hero figures labelled "Example" with fee, deposit, date and counterparty beside the rate; calculator figures say "Indicative payout"; fee and deposit text comes from config with a test; product name from `productName()` in Runway and Partners |
| Widget snippet           | Partners showed an unpkg URL for an unpublished package under a scope we may not own. The URL comes from `NEXT_PUBLIC_CERTA_WIDGET_URL` (optional SRI hash); unset, no snippet is shown                                                                                                                              |

### Discrepancies closed

| Item                              | What changed                                                                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reconciliation fields (open item) | Also compares each lock's deposit, rate, maturity, customer and receiver; `CollateralEscrow.totalHeld` against the active deposits; and `RiskManager.customerExposure` per customer against their active locks, on-chain and in the mirror. Admin explains each |
| Indexer stall (new rule)          | Nothing noticed a stopped indexer: new locks went unhedged and reconciliation still passed. Soft risk event `indexer_lag` when the cursor is more than 600 blocks behind the head for 2 minutes (alert and widen; never pauses). Defaults in code, not config   |
| Release versions                  | `CHANGELOG.md` says 0.2.0 but every package said 0.1.0, so the release check could never pass for 0.2.0. All four (npm, PyPI, `__version__`) are 0.2.0; the release check covers `__version__`                                                                  |
| Python SDK                        | `request(..., on_behalf_of=)` sends `Certa-On-Behalf-Of`, like the TS SDK                                                                                                                                                                                       |
| Hosted sandbox env                | `ADMIN_API_TOKEN`, `GOOGLE_CLIENT_IDS` (API) and `SLACK_WEBHOOK_URL`, `SLACK_ONCALL_GROUP` (hedger) were not passed through, so review, Google sign-in and paging could not work there                                                                          |
| `.env.example`                    | `KEEPER_FEED_INTERVAL_S` comment corrected (empty means the default); `SANDBOX_PARTNER_ADMIN` added (without it the deploy skips the markup grant); widget URL variables added                                                                                  |
| Guide snippets                    | Python guide snippets are now compiled in CI on 3.9, 3.12 and 3.13 (they were only matched against SDK names)                                                                                                                                                   |
| Website deploy (W14)              | `output: "standalone"`, a `web` target in `deploy/Dockerfile`, `deploy/compose.site.yml` and a "Website" section in `deploy/README.md`                                                                                                                          |
| CTA links                         | A test fails on any hard-coded or localhost href in the site's source; CI builds with placeholder app URLs so the rendered-link check runs                                                                                                                      |
| Webhook event count               | This log said 12 events in the spec; it is 8                                                                                                                                                                                                                    |

### Still open

| Item                                       | Why                                                                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Nightly samples against the hosted sandbox | Needs the hosted sandbox deployed first                                                                     |
| Sandbox partner key                        | Holds FeeRouter's full admin role on the sandbox contracts (approved); a narrower role is a contract change |

The home page order and the website caveats were closed the same day: see the next section.

## Owner decisions after the review (2026-12-04)

| #   | Decision                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Review fixes committed and pushed to `phase-6` (PR #9)                                                                                                                                                                                   |
| D2  | #6, #7 and #8 merged into `main` by the owner; #9 targets `main` and Claude merges it (merge commit) once every check is green                                                                                                           |
| D3  | **The plan's three paths in the hero**, in the redesign's look: "Lock your runway", "Get a sandbox key", "Join the pool waitlist". The calculator takes 1–365 days (7, 30 and 60 as quick picks) and the home page shows the swing chart |
| D4  | **Caveats added:** "on testnet" beside "24/7" and "1 hour to 365 days"; "partner markup may apply" beside "zero spread"                                                                                                                  |
| D5  | **0.2.0** for every package; the first tag is `v0.2.0`, pushed only after #9 is merged and the owner says "publish 0.2.0"                                                                                                                |
| D6  | **Sandbox contracts deployed** to Arc testnet (below)                                                                                                                                                                                    |
| D7  | Both blog drafts approved as written and published. The stablecoin post says "from 1 hour to 365 days" without the testnet caveat; the text is the owner's and was left as written                                                       |
| D8  | No status page for now                                                                                                                                                                                                                   |

### npm scope: `@certa-fx`

`@certa` on npm belongs to someone else. The packages are now `@certa-fx/sdk` and
`@certa-fx/widget` (org `certa-fx`, owner npm user `parry22`). Older entries in this log keep the
old name. The PyPI name stays `certa`.

**Publishing:** the first publish uses the granular `NPM_TOKEN` repository secret (expires
2027-03-04; npm revokes bypass-2FA tokens from January 2027). `release.yml` packs with pnpm and
publishes with npm 11, which uses the token when set and the job's OIDC token when it is not.
After the first publish, each package gets a trusted publisher on npmjs.com (package → Settings
→ Trusted publishing → GitHub Actions: organisation or user `parry22`, repository `certa`,
workflow `release.yml`, no environment), then `NPM_TOKEN` is deleted. PyPI uses a pending
trusted publisher (project `certa`, owner `parry22`, repository `certa`, workflow `release.yml`,
environment `pypi`).

### Sandbox deployment on Arc testnet (2026-12-04)

`DeploySandbox.s.sol` from the deployer `0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E`: 35
transactions, all successful, from block 75450146 (the sandbox `INDEXER_START_BLOCK`). Recorded
in `contracts/deployments/5042002-sandbox.json` and `packages/config/src/deployments.json`.

| Contract                      | Address                                      |
| ----------------------------- | -------------------------------------------- |
| LockManager (Sandbox)         | `0xE6adCC50102252F49f5fE09ACb0A9FAA322D1d60` |
| Settlement                    | `0xD7D2f0FA6284F67C8Dbb82788E0e11b3a72527C7` |
| CertaPool                     | `0x11A5A112EBFfa7B5A64DeF3D854eB2E71BdbbBfA` |
| CollateralEscrow              | `0x4d4aBc99c86e9990Bec11319f96910f7Ff3D2B3f` |
| RiskManager                   | `0x0cf72A4A07e0f410b7c02541E94e249A988be280` |
| OracleAdapter                 | `0x955CD4d5443A4828c1D47787e2B189858A450125` |
| FeeRouter                     | `0xAbDcf06fDb539E0eBe50EbA48c9d9571db309446` |
| HedgeVault                    | `0x3eFF8774A3391bF01554E19fAA30D1D933f5E078` |
| PriceFeedPrimary (stand-in)   | `0x71566c32B60a992029a0c6eeC832D02878BFcce4` |
| PriceFeedSecondary (stand-in) | `0x6f2FD1a9519b73881e45D1Ab3f2912645336274e` |

**Service keys.** Fresh testnet-only keys, one per job, in the git-ignored `.env.sandbox`
(`<ROLE>_PRIVATE_KEY` and `<ROLE>_ADDRESS`). The deployer key never goes to the VPS.

| Key                   | Address                                      | Role                                     |
| --------------------- | -------------------------------------------- | ---------------------------------------- |
| PRICER                | `0xC84C4741a8d57CD4e0503dFCf89714B9f25b362B` | PRICER on LockManager (signs; no gas)    |
| KEEPER                | `0x29A0de6D7371a7F9368224dc2337f1b7f06cf72d` | KEEPER on Settlement                     |
| COMPLIANCE            | `0x4d40573E84701313C4649F33b936340098f8413C` | COMPLIANCE on LockManager                |
| FEEDER                | `0xB9fFd84f11b843B00d2Ce714Cf895098AD5a086B` | FEEDER on both stand-in feeds            |
| SANDBOX_TIME_TRAVEL   | `0xD6017DE460bBcD253cf8124d3F9d145C280F9c27` | TIME_TRAVEL on SandboxLockManager        |
| RISK                  | `0x2452277Ee904B871C1faF02d820432A86dCF1691` | RISK on RiskManager                      |
| SANDBOX_PARTNER_ADMIN | `0xCe65dF06D01acE104eea7557484B6A2C8C8d471B` | FeeRouter admin (sandbox only, approved) |
| FAUCET                | `0x3Ed3613483bb2e45A7E7a4Ccae4A366ab508Ba9c` | None: holds the test USDC and EURC       |

`script/GrantSandboxRoles.s.sol` grants the roles (idempotent). `script/FundSandbox.s.sol`
tops up 2 USDC of gas per service key, 30 USDC and 20 EURC to the faucet wallet, and a 40 USDC
first deposit in the sandbox CertaPool (also idempotent). The faucet hands out 15 USDC a grant,
so it needs refilling from faucet.circle.com (20 per asset per address every 2 hours).

**Verification:** nine of ten verified on the explorer through the Blockscout v2 endpoint.
SandboxLockManager was submitted twice and is not verified yet (the v1 API answers "Too many
requests"); retry later with the same v2 call.

### Hosting on the Alpha VPS (2026-12-04, proposed)

The VPS (Ubuntu 24.04, 4 vCPU, 8 GB, x86_64) already serves TryPost: the container
`trypost-caddy` (Caddy 2, from `/opt/trypost/compose.prod.yaml`) owns ports 80 and 443 and
reads `/opt/trypost/Caddyfile`; TryPost's app publishes 127.0.0.1:8000 and 8080, which are
also Coolify's default ports. 17 GB of disk is free (another service uses 40 GB), and the 1 GB
swap is full. Coolify is not installed.

Proposed: run the sandbox with plain `docker compose` behind TryPost's Caddy rather than
install Coolify. Adding a site block and `caddy reload` does not interrupt TryPost; Coolify
would need 80/443 (its own proxy) and 8000, and about 2 GB more disk and 1 GB of memory.
Waiting for the owner's choice.

### Hosting the apps on Vercel (2026-12-04)

Owner: host what the VPS does not need to run on Vercel. Website, Runway, Partners and Pool are
Vercel projects (`certa-web`, `certa-runway`, `certa-partners`, `certa-pool`, team
`parry22s-projects`), root directory `apps/<name>`, built with
`pnpm turbo run build --filter=@certa/<name>...`, and they call the hosted sandbox API from
their servers:

| App      | URL                                                 |
| -------- | --------------------------------------------------- |
| Website  | `https://certa-web-two.vercel.app`                  |
| Runway   | `https://certa-runway.vercel.app`                   |
| Partners | `https://certa-partners.vercel.app`                 |
| Pool     | `https://certa-pool.vercel.app`                     |
| Docs     | `https://sandbox-docs.13-140-25-211.sslip.io` (VPS) |
| API      | `https://sandbox-api.13-140-25-211.sslip.io` (VPS)  |

The Admin console is not hosted: it reads the database and Redis directly and is for operators
only. Google sign-in stays off on the hosted apps until the client secret is set. The website's
`CERTA_SITE_API_KEY` is a sandbox key made through the hosted sign-up, stored only as an
encrypted Vercel variable. Deploys go from a clean `git archive`, and `.vercelignore` keeps
`.env` files out of any CLI upload.

**Faucet kept low (owner):** 5 USDC and 5 EURC a grant, at most 50 USDC a day
(`SANDBOX_FAUCET_*_MINOR` on the VPS).

**Hackathons:** see `docs/hackathons.md`.

**Hosted end-to-end check (2026-12-04):** the quickstart ran against the hosted API: a 3 USDC
lock at 0.9178, time travel to maturity, settled, `lock.settled` received. The first runs failed
with `TRANSACTION_FAILED` because the stand-in price feeds were stale: Arc's public RPC
rate-limits per IP, and the indexer's 2-second polling used up the limit, so the keeper's
price pushes failed every minute. The indexer now polls every 15 s on the VPS
(`INDEXER_POLL_MS`); both run without rate-limit errors.

## Review of Phases 7–10 (2026-12-04)

A review of the four apps against the roadmap, this log and the API they call: Runway Lock
(Phase 7, `apps/runway`), Pool (Phase 8, `apps/pool`), Partners (Phase 9, `apps/partners`) and
Admin (Phase 10, `apps/admin`). Runway Lock, Pool and Partners are now hosted on Vercel and call
the hosted sandbox API from their servers (`CERTA_API_URL`); Admin is not hosted. Every fix has a
test. No contract, API, fee, buffer or limit change; nothing deployed or published.

Checked and found right: amounts stay bigint minor units through `@certa/money`; markups are
bounded 0–500 bps on client and server; `safeNext` guards every sign-in redirect but one (below);
the Google flow is PKCE S256 with a state cookie; session cookies are httpOnly; one-time secrets
show once; state changes are Server Functions (Next checks their Origin); the schedule's
idempotency keys never double-lock; early exit sends `maxCost` and never confirms a moved price
on its own; the admin token is compared in constant time by the API; a review needs a note and
never unpauses; mismatch explanations cover every field the reconciler writes.

### Bugs fixed

| Area                                 | What was wrong, and the fix                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runway: open redirect (security)     | The sign-in page passed the raw `?next=` to the sign-up form, whose "continue" link only checked for one leading slash: `/\evil.com` passed and browsers read it as `//evil.com`. The page now checks `next` once with `nextFromQuery` (`safeNext`) and every use gets the checked value (`apps/runway/lib/next-path.ts`, `app/sign-in/page.tsx`, `sign-in-forms.tsx`; `test/next-path.test.ts`)                      |
| Runway and Partners: hosted URLs     | `CERTA_API_URL`, `NEXT_PUBLIC_CERTA_RUNWAY_URL`/`_PARTNERS_URL`, `_WEB_URL` and `_DOCS_URL` quietly fell back to localhost: on Vercel the server called localhost, Google's redirect URI was on localhost, footer links went to the visitor's machine. `configuredUrl` (`lib/hosting.ts` in both apps) keeps the local defaults only off Vercel and throws, naming the variable, when hosted (`test/hosting.test.ts`) |
| Runway and Partners: config env      | With `CERTA_ENV` unset, limits, chain and explorer came from the `local` profile: hosted Runway read wallet balances from `localhost:8545` and lost its explorer links; Partners showed local chain ids. `configEnv`/`factsEnv` pick `CERTA_ENV`, else `sandbox` when hosted, else `local` (`test/hosting.test.ts`)                                                                                                   |
| Runway and Partners: sandbox sign-up | `Certa.signup` sent neither the visitor's address nor a timeout, so hosted visitors shared the server's 5 sign-ups an hour and a hung API hung the form. `sandboxSignup` (`lib/signup.ts`) sends `X-Forwarded-For`, one Idempotency-Key per submission and a 20 s timeout (`test/signup.test.ts`)                                                                                                                     |
| Pool: hosted URLs                    | `NEXT_PUBLIC_CERTA_WEB_URL` and `CERTA_API_URL` fell back to localhost, so hosted links pointed at the visitor's machine and the waitlist posted to the Vercel function itself; a trailing slash made `//legal`. `lib/urls.ts` trims and strips slashes, and falls back only outside production; unset in production, links are left out and the waitlist says nothing was saved (`lib/urls.test.ts`)                 |
| Pool: deposit "Max"                  | Arc pays gas in USDC from the same balance, so "Max" left nothing for the deposit's gas after the approve. Max keeps 0.10 USDC back (`depositableBalance`, `lib/pool-math.ts`) and the form refuses more, saying why (`lib/pool-claims.test.ts`)                                                                                                                                                                      |
| Pool: partial claim amount           | "Only X can leave now" was `payout × part / shares`; the contract pays `min(previewRedeem(part), floor(assetsAtRequest × part / shares))`. `claimPayout` uses the contract's formula to the minor unit, and the account reads are pinned to one block (`lib/pool-math.ts`, `app/wallet.tsx`; `lib/pool-claims.test.ts`)                                                                                               |
| Pool: waitlist 409                   | A retry while the first try ran got `409 IDEMPOTENCY_KEY_IN_USE` and was told nothing was saved. It now says the sign-up is still being saved; the same key means it is never recorded twice (`lib/waitlist.ts`; `lib/waitlist.test.ts`)                                                                                                                                                                              |
| Admin: CSV formula injection         | In ";"-separator locales Excel split an unquoted `a;=1+1` into a live formula, and full-width `＝ ＋ － ＠` were not guarded. Fields with `;` are quoted and full-width starts get the apostrophe (`apps/admin/lib/csv.ts`; `lib/csv.test.ts`)                                                                                                                                                                        |
| Admin: sign-out CSRF                 | `POST /sign-out` is a Route Handler, so it had no Origin check and another site could sign the operator out; `GET /sign-out` cleared the session for any link. POST needs a same-origin `Origin` (or `Sec-Fetch-Site: same-origin`); GET clears only when the API refuses the saved token at that moment (`app/sign-out/route.ts`, `lib/request-guard.ts`; `lib/request-guard.test.ts`)                               |
| Admin: token over plain HTTP         | `ADMIN_API_TOKEN` was sent to any `CERTA_API_URL`, plain http to another machine included. It goes only over https, or http to loopback or `*.localhost`; URLs with credentials and other schemes are refused; `CERTA_ADMIN_ALLOW_HTTP=1` opts in on a trusted private network (`lib/admin-api.ts`; `lib/admin-api.test.ts`)                                                                                          |
| Admin: spoofable "reviewed" notice   | `/reconciliation?reviewed=<anything>` showed "Run marked reviewed" for any value, even a run still waiting. It shows only for a run id not in the unreviewed list, never when the list failed to load (`lib/review.ts`; `lib/review.test.ts`)                                                                                                                                                                         |

### Discrepancies closed

| Item                                   | What changed                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exposure map (roadmap #9)              | Promised "what you hold, what you owe, and when". The map added every lock's USDC notional into one "open notional" and every EURC leg into one total, so locks both ways mixed payables and receivables, and nothing showed what the wallet holds. It now shows the wallet's balances, and what you deliver and what you receive per token, overall and per month (`apps/runway/lib/exposure.ts`; `test/exposure.test.ts`) |
| Runway faucet EURC                     | The faucet sends EURC only on request (decision 2026-12-03) and Runway never asked, so a "Deliver EURC" lock could not be settled in the sandbox. Account has "Also send test EURC" (`lib/faucet.ts`; `test/faucet.test.ts`); the failed-transaction hint says so                                                                                                                                                           |
| Partners faucet EURC                   | Same gap, and the page said "Test USDC and EURC sent" when only USDC was. An "Also send test EURC" choice; the success line names EURC only when some was sent (`faucetSentLine`, `apps/partners/lib/format.ts`; `test/format.test.ts`)                                                                                                                                                                                     |
| Partners "Markup earned" (roadmap #7)  | The overview sums at most 2,000 locks; past that it now says the figure is a floor (`markupEarnedNote`; `test/format.test.ts`)                                                                                                                                                                                                                                                                                              |
| Pool: cancel after the price rose      | Since v1.2 `cancelWithdrawal` returns only shares worth the value at request and burns the rest; the page did not say so. `cancelReturnShares` uses the contract's formula and the request row shows the shares a cancel returns (`lib/pool-claims.test.ts`)                                                                                                                                                                |
| Pool: network name and RPC key in logs | The wrong-chain message always said "Arc Testnet"; it names the configured chain. A failed chain read was logged with its RPC URL (which can carry a provider key); `firstLineNoUrls` replaces URLs with `<url>` (`lib/errors.test.ts`, `lib/read-pool.test.ts`)                                                                                                                                                            |
| Admin mismatch explanations            | `describeMismatch` had no test; `lib/mismatch.test.ts` checks the source and unit of every check and field `packages/hedging/src/reconcile.ts` writes                                                                                                                                                                                                                                                                       |
| Hosted settings at build               | `turbo.json` passes `VERCEL` to `build`, so a hosted build that misses a URL fails at build rather than on the first request (strict env mode dropped it before)                                                                                                                                                                                                                                                            |

### Still open

| Item                                                                    | Why, and what it would take                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visitor address behind Vercel (**API change**)                          | The API believes `X-Forwarded-For` only from addresses in `API_TRUST_PROXY`, and Vercel's egress addresses change (fixed ones are paid). So every hosted visitor shares one bucket for sign-ups (5 an hour) and the waitlist (10 an hour), and public idempotency keys are scoped by the egress IP (`services/api/src/v1/router.ts`). Fix: trust an app server by a shared-secret header instead of its IP, and scope public keys by the forwarded client |
| Adjust a lock: amend, partial close, roll (roadmap #11)                 | Only cancel (early exit) exists. Partial close and roll need contract work (a LockManager change, priced like early exit), then API routes and Runway screens                                                                                                                                                                                                                                                                                             |
| Investor P&L screens (Phase 3 plan, "Phase 8")                          | Pool shows chain figures only. Needs a read API over `ledger_entry` per day (fee, hedge result, funding, venue fees, net) and a page with share-price history                                                                                                                                                                                                                                                                                             |
| Pool depositor allowlist (audit doc, "Phase 8")                         | Not enforced on-chain, and the page says so. Needs a CertaPool change (KYC/KYB allowlist on `deposit`)                                                                                                                                                                                                                                                                                                                                                    |
| Older pool withdrawal requests                                          | The wallet scans the newest 500 request ids; an older open request would not show. Needs requests by owner from the indexer or explorer logs, or a per-owner index on CertaPool                                                                                                                                                                                                                                                                           |
| Members and on-behalf-of in Partners (roadmap #6)                       | No members screen: the API has no member list, invite or role-change routes. On-behalf-of exists in the API and SDK, but the dashboard needs a platform-admin flag and an organisation picker to use it                                                                                                                                                                                                                                                   |
| Volume tier reporting (roadmap #2)                                      | Not built: volume tiers are website-only by the owner's decision (2026-12-03), so there is nothing to report                                                                                                                                                                                                                                                                                                                                              |
| Google sign-in on Vercel preview deployments                            | The redirect URI comes from the one configured app URL and Google needs each URI registered, so Google sign-in works only on that host. Sandbox-key sign-in works everywhere                                                                                                                                                                                                                                                                              |
| Admin operator identity, session expiry, sign-in limit (**API change**) | The audit row's actor is the name typed at sign-in, the 12-hour limit is only the cookie's, and `/admin/*` has no rate limit. Needs per-operator sign-in (for example Google with an admin allowlist) and API-issued operator sessions                                                                                                                                                                                                                    |
| Exposure map past 1,000 locks                                           | Totals cover the first 1,000 locks, and the page says so. Needs a summary endpoint, or separate paging of open locks by `status`                                                                                                                                                                                                                                                                                                                          |

### Open items closed (2026-12-04)

Four rows of the review's "Still open" table. No contract, fee, buffer, limit or schema change.

| Item                                       | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Faucet low-balance alert                   | Floors `SANDBOX_FAUCET_LOW_USDC_MINOR` (default 20 USDC) and `SANDBOX_FAUCET_LOW_EURC_MINOR` (default 10 EURC; `0` turns one off). Below a floor, or below one grant, the API alerts through the risk alerts' channels (`SLACK_WEBHOOK_URL`, `ALERT_EMAIL_TO`), at most once per asset every 6 hours (Redis `SET NX PX`, shared by every API process). A grant the wallet cannot cover still answers 503 `FAUCET_EMPTY`, now saying what it holds and what a grant is. The sandbox compose passes the floors and `SLACK_WEBHOOK_URL` to the API |
| Managed lock retry after the indexer links | A managed retry from the caller that made the quote, once the nonce is used on-chain, gets the existing lock back: 200 with the same body as a first success (the lock as it stands, `transactions: []`). The indexer's `unsigned` row becomes `managed` with the retry's `reference`. Anyone else, an unsigned request, or a different reference still gets 409 `QUOTE_USED`. The spec documents the 200                                                                                                                                       |
| Ledger with no lock open                   | A day with no lock open posts its hedge result, funding and venue fees (and a zero yield) under the ledger key `book`, so the day's venue totals are never dropped. A day with nothing at the venues still posts nothing                                                                                                                                                                                                                                                                                                                        |
| Licence placeholder (W11)                  | The footer's Governance column has "Licence: to be confirmed" (links to `/legal#licence`); `/legal` has a "Licence" block with the "for counsel" marker. Both from `apps/web/messages/en.ts`                                                                                                                                                                                                                                                                                                                                                    |

The Quickstart samples (and the docs page around them) now lock 3 USDC, and say the faucet's grant
depends on the deployment (5 USDC in the hosted sandbox, at most 50 a day: owner decision).

## Window locks (2026-12-04)

Owner metric: "Flexible (window) locks: customer uses the rate early, mid-window and at expiry,
all correct." A window lock fixes a rate for a notional and a window `[windowStart, maturity)`:
inside it the customer draws down any part of the USDC leg at the locked rate, any number of
times; what is left settles at maturity (or cancels, or defaults) as a regular lock does.

| Decision                               | What, and why                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Additive contracts                     | No deployed contract changes. `WindowLockManager` is new (EIP-712 domain "Certa WindowLockManager" v1, a `WindowQuote` with `windowStart`) and `WindowSettlement` is `Settlement` plus `drawdown`. Both reuse CertaPool, RiskManager, FeeRouter and CollateralEscrow through roles                                                                                                                                                                                            |
| Lock ids above 10^12                   | Window lock ids start above `1_000_000_000_000`, so they never collide with LockManager's in the shared escrow, pool and fee router. Services route by id (`isWindowLockId`): the keeper, the API's settle and cancel, sandbox time travel                                                                                                                                                                                                                                    |
| Configuration read from LockManager    | KYB allowlist, pairs, tenor and notional bounds and the PRICER key are read from LockManager, so compliance and pricing keys are managed once                                                                                                                                                                                                                                                                                                                                 |
| A float of its own                     | Settlement's lock manager is immutable, so WindowSettlement is a second instance with its own USDC and EURC float, topped up by the treasury (`fundFloat`, TREASURY role) like Settlement's. A drawdown or settlement the float cannot pay is owed to the receiver (claimable), as in Settlement                                                                                                                                                                              |
| Pricing at the worse end of the window | The forward is the worst for the customer across the window: F is monotonic in time, so it is the lower of F(windowStart) and F(maturity) when they sell USDC, the higher when they buy. Hedge cost, buffer, fee and deposit are as for a regular lock to maturity (buffer over the whole tenor). Risk limits (per lock, per customer, pool utilisation) count the whole notional at creation; each drawdown releases its part                                                |
| Drawdown rounding                      | Selling USDC: deliver the amount, receive `floor(usdc × rate)`. Buying USDC: receive the amount, deliver `ceil(usdc × rate)`. Deposit back `floor(deposit × usdc / remaining)`. Each capped at what is left; a drawdown of everything left (or the settlement at maturity) takes exactly the remainder, so the parts add up to the lock's terms. The API computes the same figures (`drawdownAmounts`) from the chain's remainder (the mirror can trail a confirmed drawdown) |
| Reserve shrinks with the remainder     | After each drawdown the pool reserve becomes `ceil(reserve at creation × remaining / notional)`. If re-reserving would fail because the pool is over-reserved (reserved > total after a loss), the lock keeps its larger reserve: never a revert in the customer's path                                                                                                                                                                                                       |
| The mirror holds the remainder         | `lock` rows (kind `window`) hold what `getLock` returns: the remainder, with `drawnUsdc` and `drawdowns`; `lock_drawdown` rows (append-only, like the other ledgers) hold each drawdown. The API's lock has `window` (null on a regular lock) with `remaining`; settle, cancel and previews use the remainder                                                                                                                                                                 |
| `deposit.low` on quote amounts         | The keeper's deposit check compares the deposit with the mark-to-market loss on the quote's amounts. A drawdown shrinks both pro rata, so the ratio, and the alert, are unchanged: no special case                                                                                                                                                                                                                                                                            |
| Sandbox time travel keeps the window   | `SandboxWindowLockManager.advanceMaturity` moves `windowStart` by the same amount as maturity, so the window keeps its length. `POST /v1/sandbox/locks/{id}/advance` adds `window_start` (opens now) and `mid_window` (now halfway); `maturity` and `grace_end` work as before. Nothing moves later                                                                                                                                                                           |
| API, events, SDKs                      | `windowStart` on `POST /v1/quotes`; `POST /v1/locks/{id}/drawdowns` (`unsigned` returns approve + `drawdown`; `managed` sends them) and `GET` for the list; webhook `lock.drawdown`. TypeScript SDK `locks.drawdown` / `locks.drawdowns`, Python `locks.drawdown` / `locks.drawdowns`. Runway creates window locks and draws down from the lock page. Guide: "Use a rate in parts: window locks"                                                                              |
| Proof                                  | `scripts/metrics/window-locks.ts` (local stack: `scripts/metrics/window-locks-local.sh`): a window lock drawn early, mid-window and at expiry, both sides, checked against the chain (amounts at the locked rate, remainder, deposit, reserve, escrow, pool, wallet balances with gas, float paid not owed) and against the API                                                                                                                                               |

### Deploying to the Arc sandbox

Not run by the agent that built this (no transactions on a public network). With the sandbox
deployer's key in `.env` as `DEPLOYER_PRIVATE_KEY`, and the hosted keeper's and time-travel
addresses:

1. `cd contracts && KEEPER_ADDRESS=0x… SANDBOX_TIME_TRAVEL_ADDRESS=0x… pnpm deploy:window:sandbox:testnet`
   (`sh ./scripts/deploy-testnet.sh script/DeploySandboxWindowLocks.s.sol`). It deploys
   SandboxWindowLockManager and WindowSettlement, adds them to `deployments/5042002-sandbox.json`
   and syncs `packages/config/src/deployments.json`. Roles it grants (the deployer must be admin
   of the existing contracts): OPERATOR on CertaPool, RiskManager and FeeRouter to
   WindowLockManager; OPERATOR on CollateralEscrow to WindowLockManager and WindowSettlement;
   OPERATOR on WindowLockManager to WindowSettlement; KEEPER and TREASURY on WindowSettlement to
   the deployer, KEEPER to `KEEPER_ADDRESS`; TIME_TRAVEL on the window manager to the deployer and
   `SANDBOX_TIME_TRAVEL_ADDRESS`.
2. Optional, idempotent: `GrantSandboxRoles` (it now also grants the window contracts'
   TIME_TRAVEL and KEEPER).
3. Fund the float as TREASURY: approve, then `WindowSettlement.fundFloat(EURC, …)` and
   `fundFloat(USDC, …)`. FundSandbox does not do this.
4. Commit the synced `packages/config/src/deployments.json` and redeploy the API, indexer and
   keeper: with `WindowLockManager` and `WindowSettlement` in the config, window quotes and
   drawdowns are on (without them, `windowStart` and drawdowns answer 503 `UNAVAILABLE`).

### Still open

| Item                                 | Why, and what it would take                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mainnet window locks                 | Only the sandbox deploy is scripted to run; `DeployWindowLocks` (production manager) exists but needs the same sign-off as the rest of mainnet                            |
| One float or two                     | WindowSettlement's float is separate from Settlement's, so the treasury funds two. Merging needs a Settlement that accepts more than one lock manager (a contract change) |
| Over-reserved pool keeps the reserve | After a loss that leaves the pool over-reserved, a drawn-down lock keeps its full reserve until it closes. Fine for testnet; a rebalancing pass could release it later    |
| Hedging per drawdown                 | Exposure is the mirror's remainder, so the hedge target falls once the indexer has a drawdown, on the hedger's next pass; there is no event-driven partial unwind         |

## Hedge rules (2026-12-04)

The owner's metric "Auto-hedging": a rule ("hedge 70% of monthly euro payroll") fires on
schedule three times in a row. A hedge rule is a standing order per customer; the keeper quotes
and locks each payment of it through the API's own code.

| Topic               | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model               | `hedge_rule` (migration `20261204100000_hedge_rules`): customer, pair and side, `amount` in minor units of `amountCurrency` (USDC or EURC), `hedgeBps`, cadence (`monthly` day 1–31 at an hour UTC, shorter months use their last day; `weekly` ISO weekday; `minutes`, sandbox and local only), `tenorSeconds`, `execution`, optional `maxPerRunUsdc`, status `active`, `paused` or `archived`. At most 25 rules per organisation that are not archived                                                                                                      |
| Slot and tenor      | A slot is the payment date. The rule fires `tenorSeconds` before it and each lock matures on it (`maturity` = slot). `tenorSeconds` runs from the shortest lock plus a quote's life plus 5 minutes (3,930 s by default) to the longest lock, so a quote made at the fire time is never too short                                                                                                                                                                                                                                                              |
| Runs                | `hedge_rule_run`, unique on (rule, slot): each payment is claimed once by a conditional update of the rule's next slot, so two keepers (or a keeper and a sandbox run-next) never lock it twice. A run records the slot, when it was due and fired, the trigger (`schedule` or `sandbox`), the quote and lock ids, the target amount, the USDC notional, whether it was capped, and the outcome with its error code and reason                                                                                                                                |
| Same code paths     | `quoteForCustomer` (POST /v1/quotes) and `acceptQuote` (POST /v1/locks) were pulled out of their routes; the runner calls them with a principal acting as `hedge_rule:<id>`. Risk limits, KYB, the per-customer quote cap, paused pricing, stale or disagreeing feeds, and the pool's capacity all refuse a run exactly as they refuse a request                                                                                                                                                                                                              |
| Refusals and errors | An API refusal (`LIMIT_EXCEEDED`, `KYB_REQUIRED`, `TENOR_OUT_OF_RANGE`…) ends the run as `refused` and is never retried. Transient errors (`STALE_PRICE`, `FEEDS_DISAGREE`, `RATE_LIMITED`, `UNAVAILABLE`, `INTERNAL`, `QUOTE_EXPIRED`, `TRANSACTION_FAILED`, `IDEMPOTENCY_KEY_IN_USE`) leave it `running`, never locked on that price or state; the keeper tries again after 3 minutes, up to 3 tries, then `failed`. Before a retry it checks whether the first quote's nonce was used on-chain, so a crash between sending and recording never locks twice |
| Missed payments     | Slots that passed while no keeper ran are recorded as `refused` with `MISSED` (the newest 12; older ones only counted in the log), and the rule moves on to the next slot it can still lock in time. Pausing records nothing; resuming starts from the first slot at least `tenorSeconds` away                                                                                                                                                                                                                                                                |
| EURC amounts        | A EURC payment is sized in USDC at the indicative forward for the slot, rounded up, a moment before the quote; the lock's EURC leg lands within a few basis points of the hedged share. USDC payments lock the hedged share as the notional                                                                                                                                                                                                                                                                                                                   |
| Execution           | `managed` (sandbox and local only, like managed locks): Certa signs from the customer's sandbox wallet. `notify`: no quote (quotes live 30 seconds), a `hedge_rule.due` event per slot for the partner to quote and lock with the customer's own wallet                                                                                                                                                                                                                                                                                                       |
| Events and audit    | `hedge_rule.fired` (locked), `hedge_rule.failed` (refused or failed) and `hedge_rule.due` (notify), each carrying the run. Every run outcome and every rule change (created, updated, paused, resumed, archived) is an audit entry                                                                                                                                                                                                                                                                                                                            |
| API                 | `POST/GET /v1/hedge-rules`, `GET/POST/DELETE /v1/hedge-rules/{id}` (DELETE archives: the role has no DELETE, and runs keep their rule), `GET /v1/hedge-rules/{id}/runs`, and sandbox `POST /v1/sandbox/hedge-rules/{id}/run-next` (runs the next slot now). In the spec, both SDKs (`hedgeRules`, `hedge_rules`) and the docs guide "Hedge a recurring payment automatically"                                                                                                                                                                                 |
| Keeper              | A `hedge-rules` job every `KEEPER_HEDGE_RULES_INTERVAL_S` (default 15). The keeper imports the runner from `@certa/api/hedge-rules`, so it now needs `PRICER_PRIVATE_KEY`, `CERTA_ENCRYPTION_KEY` and `REDIS_URL` like the API (the sandbox compose passes them). Without a quote signer, managed runs fail with `UNAVAILABLE` and notify rules still run                                                                                                                                                                                                     |
| Runway              | "Auto-hedge": "Hedge 70% of my €X monthly payroll, on day N", locked 7 to 90 days ahead; pause, resume, archive, run the next payday now, and each rule's run history with its streak                                                                                                                                                                                                                                                                                                                                                                         |
| Proof               | `scripts/metrics/hedge-rules.ts`: a EURC payment due every minute, three scheduled `ok` runs in a row on consecutive slots, 70% each, three active locks maturing on their slots. `scripts/metrics/hedge-rules-local.sh` runs it on a fresh local stack; against the hosted sandbox set `CERTA_API_URL` and `CERTA_API_KEY`                                                                                                                                                                                                                                   |

## Testnet success metrics harness (2026-12-04)

`scripts/metrics` (`@certa/metrics`) proves the owner's testnet metrics against a running API, the
hosted sandbox by default, and writes `docs/metrics/report.md`. How to run it, the keys, the funds
and the timed-run checklist: `docs/metrics/README.md`. What it needed elsewhere:

| Item                                    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Checked on the chain                    | Every metric reads Arc testnet itself: a payout is the `Transfer` from Settlement to the receiver in the settle transaction (balances move with gas, which Arc pays in USDC), compared to the locked amount to the minor unit; the cancel split and the default seizure against `LockManager.cancelLock` and `Settlement.settleDefault`; the use cap against `RiskManager.checkNewLock`'s own inequality                                                                                                           |
| Pool notice on a fork                   | The 7-day notice cannot be waited out on testnet, so `pool-notice.ts` runs `arc-anvil` forked from Arc testnet with `evm_increaseTime`, with a fresh account (anvil's default accounts are on Arc USDC's block list), and reads the live pool read-only. Nothing is sent to the public network                                                                                                                                                                                                                     |
| Kill switch                             | Paused with a RISK or PAUSER key, unpaused with the DEFAULT_ADMIN_ROLE key (`unpause` is admin-only by design: lifting a pause is a bigger decision than making one). The script refuses to start without both, and never lifts a pause it did not make                                                                                                                                                                                                                                                            |
| Webhook delivery log                    | Every delivery attempt is kept (`webhook_delivery_attempt`: outcome, HTTP status, error, timings), append-only for the API role (`REVOKE UPDATE`). Read with `GET /v1/webhooks/{id}/deliveries` (admin scope, newest first, `status` filter) and `GET /v1/events/{id}/deliveries` (read scope). The soak checks webhooks through this log and, with a tunnel of your own, a local receiver that verifies signatures; it never uses a public request bin                                                            |
| Managed lock confirmed from its receipt | `POST /v1/locks` with `managed` reads `LockCreated` from the receipt it just waited for: the lock answers `active` with `confirmedAt` (the block's time), no longer pending until the indexer's next poll (15 s hosted). The indexer later links its mirror row and keeps that `confirmedAt` (`openedAt` stays the indexer's). Settle, cancel and time travel need the mirror, so for a lock confirmed but not yet indexed they wait for it, up to 25 s, before answering `409` "being indexed" with `Retry-After` |
| Owed payouts                            | A payout Settlement's float cannot cover is recorded as owed (`PayoutOwed`) and only its receiver can claim it (no contract change). The keeper's `payouts` job (local and sandbox only, every `KEEPER_CLAIM_INTERVAL_S`, default 120) claims for Certa-held wallets once Settlement holds enough; a customer's own wallet calls `Settlement.claim(token)`. FundSandbox's `fundFloat` step tops `floatAvailable` up to a target (default 10 EURC) after what is owed, so running it twice sends nothing            |
| Faucet amounts in the spec              | `sandboxFaucet` said 15 USDC and 300 a day; it now says the grant depends on the deployment (5 USDC and 5 EURC, 50 a day, in the hosted sandbox) and that a second request within 24 hours is `429 RATE_LIMITED`                                                                                                                                                                                                                                                                                                   |

## Integration: window locks, hedge rules and the metrics harness (2026-12-04)

The three branches (#18, #16, #17) were merged into one, in that order. Where they met:

| Item                                    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One accept path                         | The managed receipt fast path (`active` with `confirmedAt` from `LockCreated`) lives in `acceptQuote`, so `POST /v1/locks` and hedge rule runs both get it; the runner passes its logger for a failed receipt read. `quoteForCustomer` passes `windowStart`                                                                                                                                                                                                                                            |
| Receipts of window locks                | `lockCreatedIn` reads `LockCreated` from LockManager or WindowLockManager (the same event), so a managed window lock is confirmed from its receipt too; the nonce check asks both managers                                                                                                                                                                                                                                                                                                             |
| Waiting for the mirror                  | Settle, cancel, sandbox advance and drawdowns wait for the indexer (`mirrorFor`) before they act on a lock confirmed from its receipt; then window locks use the remainder (settle, cancel) and the window travel (`window_start`, `mid_window`)                                                                                                                                                                                                                                                       |
| Owed payouts of WindowSettlement        | The keeper's `payouts` job runs once per settlement contract: Settlement and, where deployed, WindowSettlement (its own float and `PaymentDeferred` events)                                                                                                                                                                                                                                                                                                                                            |
| Migration order                         | The delivery log migration is `20261204110000_delivery_log_confirmed_at` (it shared the `20261204100000` prefix with `hedge_rules`; none was applied anywhere yet), so the order is window locks, hedge rules, delivery log                                                                                                                                                                                                                                                                            |
| Window locks and hedge rules as metrics | `window-locks.ts` and `hedge-rules.ts` are scripts of `@certa/metrics`: they record `window-locks` and `hedge-rules` results, and `run-all` runs them (`METRICS_ONLY=window-locks,hedge-rules`). The local proofs keep their results with their logs                                                                                                                                                                                                                                                   |
| Window pricing on the hedge forward     | With the hedge demo's pricing (rate built on what the perp hedge locks, H = S / (1 ± φ·t), with the venue fee twice), a window lock's rate is built on H at the window end worse for the customer: the lower H when they sell USDC, the higher when they buy. With no funding H is spot at both ends, so a window costs nothing extra; the fair forward F at the chosen end is what the hedge cost is read against, and on a tie it names the end. Quotes show both ends' F and H and `windowWorstEnd` |

## Hedge demo: simulated market (2026-12-04)

Owner's metric "The hedge visibly works": time travel each lock to settlement under four EUR
scenarios (+10%, −10%, flat, a 20% shock); in each, Certa's net result lands within ±0.05% of
the notional of the margin the quote priced in, shown on a chart where the lock's P&L and the
hedge's mirror each other and the net stays flat. edgeX and Hibachi are not on Arc testnet, so
the sandbox hedges at a simulated venue. Every place the results appear carries the label
"Simulated hedging market following the live EUR/USD price; edgeX/Hibachi are not on Arc
testnet yet".

### Design

- **Adapters `sim`** (`CERTA_ADAPTER_PRICE_FEED=sim` and `CERTA_ADAPTER_FX_VENUE=sim`, both or
  neither; refused wherever mock prices are refused, so local and the sandbox deployment only).
  Two price feeds and a venue (`SimVenue`, a `MockVenue` with a fee per fill and funding;
  defaults 2 bps and the configured rate gap, see below) read one `SimMarket`: the live EUR/USD price (Coinbase's spot, the ECB
  rate through Frankfurter when Coinbase fails; sane band 0.5–2), polled at most once per
  `CERTA_SIM_POLL_SECONDS` (30–3600, default 60) across every process (a Redis `SET NX PX`
  claim), with an operator overlay on top. When the source is down the last price is kept and
  the API's `/health` reports `market.status: degraded`; health never fails on it.
  `CERTA_SIM_FIXED_EURUSD` fixes the price instead (offline runs, tests).
- **Overlay**, shared in Redis (`certa:sandbox:market:*`) by the API, keeper and hedger:
  `move` (to `eurMoveBps` from the live price, linear over `rampSeconds`, at most 600), `shock`
  (at once), `stale` (the price freezes, dated two minutes back, so quotes refuse
  `503 STALE_PRICE` at once and the keeper stops pushing), `clear`. Moves are capped at ±30%.
  Every overlay expires: `ttlSeconds` default 900, at most 3600 (a Redis TTL, so it ends even if
  no process runs). Each change is recorded with who made it (the last 50; the API shows 10).
- **Routes** (`services/api/src/v1/sandbox-market.ts`, one registration line in `v1/index.ts`):
  `GET /v1/sandbox/market` (public), `POST /v1/sandbox/market` (operators),
  `GET /v1/sandbox/hedge` (the hedger's positions and newest orders) and
  `GET /v1/sandbox/hedge/report` (per lock, read-only). All answer `422 NOT_AVAILABLE_IN_MODE`
  outside local and the sandbox, or when the stack runs on the scripted mock prices.
- **Who may move it**: `Authorization: Bearer` with `ADMIN_API_TOKEN` or the new
  `SANDBOX_OPS_TOKEN` (constant-time compare), never an API key: the market is shared by every
  sandbox user, like the on-chain stand-in feeds. Neither set: `503`. The body's `actor`
  (letters, digits, spaces, `._-`; no emails) is recorded as `"<actor> (sandbox-ops token)"`
  and logged.
- **`HEDGE_MIN_NOTIONAL_MINOR`** overrides `hedging.rebalanceThresholdUsdcMinor` (whole USDC
  minor units). Refused in production, where the approved $5K threshold stays. Unset anywhere:
  unchanged.
- **Per-lock attribution** (`packages/hedging/src/attribution.ts`, `attribution-db.ts`). The
  hedger trades the pool's net book, so a lock's slice is found by time: its entry is the first
  filled order in the hedge's direction after the lock opened, its exit the first the other way
  after it closed (each within ten minutes). Lock P&L is the pool's side marked at the exit
  order's mid (`N − EURC/mid` for sell_base); hedge P&L is the lock's slice, its EURC at the
  entry fill (`Q = EURC/entry`), opened and closed at the fills; venue fees are each order's fee
  pro rata; funding accrues on the slice at the configured rate while it is open. Priced margin = fee + N·(forward − rate)/forward − N·hedge cost bps,
  all from the quote's stored components. `pass` means |net − priced| ≤ 5 bps of N, given only
  once the slice has closed (basis `settled`). The hedger now records the mid with each order
  (`reason.mid`). The public list shows only locks whose `reference` starts `hedge-demo:`; any
  lock can be read by its id (not guessable). Other users' locks share the hedge, so a demo
  lock's slice is clean only while the runner's locks are the only flow in their window; the
  report says `mark` when no exit order follows.

### Guards against a 20% jump (checked)

- **Oracle**: `OracleAdapter` checks staleness (3600 s) and that the two feeds agree within
  15 bps; it has no jump limit, and `PushedPriceFeed` has no heartbeat or jump limit either. The
  keeper pushes both feeds in one pass whenever either is 20 minutes old or 5 bps off, so a
  shock reaches the chain within `KEEPER_FEED_INTERVAL_S` (60 s); in the seconds between the two
  pushes OracleAdapter refuses with `PricesDisagree`. Test: keeper `feeds.test.ts`.
- **LockManager** checks a quote against the oracle (300 bps) at lock creation only. Settlement
  is physical and reads no price, so a shock never blocks settlement. Right after an overlay is
  cleared the chain lags the market by up to a minute and new locks revert; the scenario runner
  quotes again until one goes through.
- **Risk monitor**: a market move over 200 bps in 5 minutes is a soft breach (alert, buffers
  ×2), as intended. All feeds stale would be a hard breach and pause new locks on-chain, which
  only the owner's ADMIN key can undo in the hosted sandbox, so in sim mode the risk loop reads
  the market ignoring the `stale` drill (it still watches the live price). The drill pauses
  quotes (STALE_PRICE), never the chain.

### Pricing and hedging fixes (decided 2026-12-04, delegated by the owner)

The first runs left a gap that grew with the tenor (+11 bps on a 30-day 50,000 USDC lock): the
quote charged the venue's funding on top of the forward points (the carry counted twice, or
kept by Certa when the venue charged none), priced one venue fill where the hedge pays two, and
the hedge was sized on the lock's USDC while the lock pays a fixed EURC amount. All three are
fixed, so lock P&L + hedge P&L equals the priced margin by construction, at any tenor:

1. **Priced off what the perp hedge locks** (`packages/pricing-model/src/price.ts`). A perp is
   struck at spot and pays (or earns) funding while open; it never earns the forward points. So
   the rate is built on `H = S / (1 + φ·t)` (sell_base) or `S / (1 − φ·t)` (buy_base), φ the
   funding the hedge pays a year (signed: a venue rate of −150 bps, shorts paying, is φ = +1.5%
   for the short-USDC hedge of a sell_base lock and −1.5% for the long hedge of a buy_base
   one). The hedge holds E/S of USDC and funding accrues on that, so its result at maturity is
   `N − E·(1 + φ·t)/S`: dividing by `1 ± φ·t` makes this exact. Then
   `rate = H × (1 ∓ (2 × venue fee + slippage + buffer))`. The components are reported as
   before (`rate = F × (1 ∓ (hedgeCostBps + bufferBps))`); `fundingBps` is now the hedge's
   funding net of the forward points, signed, and new components `hedgeForward` (H) and
   `venueFundingBpsPerYear` show the inputs.
   Why not the alternative (strike or mark the hedge at the forward and let the forward points
   accrue): a perp does not accrue forward points, so marking it at the forward would make the
   report agree while the venue's cash did not. Pricing off H makes the venue's own books, the
   attribution and the quote agree. A venue whose funding tracks the rate gap prices at F, as
   before; one charging less raises sell_base rates and lowers buy_base ones, and the reverse.
   Funding credits are now passed on (the old engine counted a funding credit as zero, because
   funding can turn). The quote uses the venue's funding rate when it is made: if funding turns
   over a lock's life, Certa carries the difference, as it did before when funding rose.
2. **Venue fee as a round trip**: `2 × venueFee` in the rate and in `hedgeCostBps`.
   `venueFeeBps` in the components stays the per-fill fee. The early-exit price
   (`cancel.ts`, one unwind fill) is unchanged.
3. **Hedges sized on the EURC leg** (`packages/hedging/src/hedger.ts`, `exposure.ts`). The
   hedger targets the EURC the open locks owe net (`eurcExposure`) against the EURC its
   positions hold (size × entry rate), and converts the gap to USDC: at the mid to open, at the
   position's own entry to close. The $5K threshold still compares the gap in USDC, the slippage
   cap, child sizes, limits and the production threshold are unchanged. Per-lock attribution
   sizes each lock's slice the same way (`Q = E / entry`), and funding accrues on that slice.

**Quoted prices change** (bps of the rate; positive is better for the customer; EUR/USD 1.08,
SOFR 4.03%, €STR 2.445%, venue fee 2 bps a fill; the buffer and slippage are unchanged):

| Venue                                  | Side      | 1 day | 30 days | 180 days |
| -------------------------------------- | --------- | ----- | ------- | -------- |
| Mock venue (funding −150 bps, default) | sell_base | −1.6  | +11.0   | +75.8    |
| Mock venue (funding −150 bps, default) | buy_base  | −2.0  | −2.7    | −5.2     |
| Simulated venue (funding 0, override)  | sell_base | −1.6  | +11.0   | +75.2    |
| Simulated venue (funding 0, override)  | buy_base  | −2.4  | −15.0   | −79.2    |
| Simulated venue (default: −158.5 bps)  | sell_base | −2.0  | −2.0    | −2.9     |
| Simulated venue (default: −158.5 bps)  | buy_base  | −2.0  | −2.0    | −1.1     |

Every quote pays 2 bps more for the second venue fill. With the mock venue's −150 bps, sell_base
was charged 150 bps a year of funding on top of forward points worth 158.5: it now pays only
the difference, so long sell_base locks improve. buy_base locks no longer get the forward points
for free (the long hedge earns 150, not 158.5). With funding 0 the hedge locks spot:
sell_base keeps the carry, buy_base pays it, so quotes drift from the fair forward with the
tenor. The simulated venue's funding therefore defaults to the configured rate gap,
`simVenueFundingBps(config.pricing.model)` = €STR − SOFR = −158.5 bps a year (shorts pay
longs), as a perp's funding tracks it with no arbitrage. Its hedge then locks about the fair
forward, and sandbox quotes match the forward-points explanation and the backtest: the last two
rows compare them with the previous sim quotes (funding 0, priced at the forward), so −2 bps
is the second fill and the rest, under 1 bp at 180 days, is linear funding against compounded
forward points. `CERTA_SIM_VENUE_FUNDING_BPS` still overrides it (whole bps); the mock venue
now accrues funding to 0.001 bp. The fee (30 bps) and deposit do not change. The backtest (`docs/backtest.md`) now assumes a venue whose funding tracks the rate gap,
so its hedge locks the fair forward: hedge cost doubles to the two fees (for example $1,032
on 255 one-day locks, was $523), hedged P&L is unchanged at $79,483 (fee plus buffer), and the
unhedged book makes $3,797 more because every rate is 2 bps wider.

### Results

`pnpm --filter @certa/hedging hedge:scenarios`, in memory: the real quote engine and hedger on
the simulated market and venue; sell_base locks; EUR/USD 1.08 fixed; venue fee 2 bps a fill,
funding the default −158.5 bps a year. Net − priced margin, bps of the notional (the target
is ±5):

| Tenor    | Notional (USDC) | EUR +10% | EUR −10% | EUR flat | EUR +20% shock | Result   |
| -------- | --------------- | -------- | -------- | -------- | -------------- | -------- |
| 1 day    | 3               | −0.01    | −0.01    | −0.01    | −0.01          | All pass |
| 1 day    | 50,000          | −0.01    | +0.02    | 0        | −0.02          | All pass |
| 30 days  | 3               | 0        | +0.01    | 0        | +0.01          | All pass |
| 30 days  | 50,000          | 0        | +0.03    | +0.01    | −0.01          | All pass |
| 180 days | 3               | +0.05    | +0.04    | +0.04    | +0.05          | All pass |
| 180 days | 50,000          | +0.04    | +0.07    | +0.05    | +0.03          | All pass |

With other funding at the venue, 180 days, 50,000 USDC: 0, −0.01 to +0.03; −150 bps a year,
+0.03 to +0.06; +150, −0.04 to 0. What is left is rounding and the hedger's hourly rebalancing. A test
(`scenario-runner.test.ts`) holds 30 and 180 days, with and without funding, under 0.2 bps.

The committed run, charted at `/hedge-demo` in the docs, is `sites/docs/lib/hedge-demo.json`:
3 USDC one-day locks at the live EUR/USD (1.081215, Coinbase), default funding, all four
within 0.01 bps.

| Scenario       | Lock P&L | Hedge P&L | Net     | Priced margin | Result |
| -------------- | -------- | --------- | ------- | ------------- | ------ |
| EUR +10%       | −0.2976  | +0.2998   | +0.0099 | 0.0099        | Pass   |
| EUR −10%       | +0.3020  | −0.2998   | +0.0099 | 0.0099        | Pass   |
| EUR flat       | +0.0022  | 0.0000    | +0.0099 | 0.0099        | Pass   |
| EUR +20% shock | −0.5974  | +0.5996   | +0.0099 | 0.0099        | Pass   |

Amounts in USDC; the net is after the hedge's two venue fees (0.0006 a fill).

### Running it

- In memory (CI; no chain, database or network unless `--live`):
  `pnpm --filter @certa/hedging hedge:scenarios [--live | --eurusd 1.08] [--notional 3] [--tenor 86400] [--out FILE]`.
  Writes the JSON report and exits 1 unless every scenario passes.
- Against a stack running `sim` with `HEDGE_MIN_NOTIONAL_MINOR` at most the notional (local, or
  the hosted sandbox):
  `CERTA_SANDBOX_KEY=sk_test_… SANDBOX_OPS_TOKEN=… pnpm --filter @certa/hedging hedge:scenarios --api <url>`.
  One customer with a Certa-held wallet, one faucet grant, four 1 USDC one-hour locks
  (`reference: hedge-demo:<scenario>:<run>`), each hedged, moved (a 45 s ramp, or a shock),
  advanced to maturity, settled (managed), and read back from the report once the hedge has
  closed. The key and token come from the environment only, never flags, and are never printed.
- The docs page reads `GET /v1/sandbox/hedge/report` and shows the sandbox's newest fully
  settled demo run, or the committed run when there is none.

### Still open

| Item                           | Note                                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosted run                     | Set `CERTA_ADAPTER_PRICE_FEED=sim`, `CERTA_ADAPTER_FX_VENUE=sim`, `HEDGE_MIN_NOTIONAL_MINOR=100000` and `SANDBOX_OPS_TOKEN` on the sandbox, then run api mode |
| Hedger restart                 | The simulated venue's book lives in the hedger process; a restart starts it flat, and the next sweep re-hedges the open book at the market then               |
| Shared hedge in a busy sandbox | Attribution by time is exact only while the demo's locks are the only flow in their window                                                                    |

## Product name: WeaveOS (2026-12-05)

Owner decision: the product is called **WeaveOS**, on the domain `weaveos.xyz`. Only what a
person sees changes; code identifiers keep the old name so nothing published or deployed breaks.

### What changed

- The default product name (`productName` in `@certa/config`, `CERTA_PRODUCT_NAME` in
  `.env.example` and the deploy compose files) is now `WeaveOS`. Every app, the docs site, the
  API health report and the counterparty label ("WeaveOS (testnet)") read it from there.
- Hard-coded brand text: the API's error messages and sign-in email, OpenAPI prose (and the
  generated SDK types), SDK and widget READMEs, package descriptions and doc comments, the SDK
  webhook error, the widget's default counterparty, docs-site guides and samples, the examples,
  the website's second blog post (now `/blog/how-weaveos-hedges-your-lock`) and the README.
- Default public URLs: SDK base URL `https://api.weaveos.xyz` (TypeScript and Python, not live
  yet), API docs links `https://docs.weaveos.xyz`, metrics harness and deploy guide
  `https://sandbox-api.weaveos.xyz` and `https://docs.weaveos.xyz`, Google OAuth redirects in
  the owner hand-off `https://app.weaveos.xyz` and `https://partners.weaveos.xyz`. The other
  hosts are `https://weaveos.xyz` (website) and `https://pool.weaveos.xyz` (Pool); they are set
  per deployment through the `NEXT_PUBLIC_CERTA_*_URL` variables. DNS is still to be set up.

### What deliberately stays `Certa`

| Kept                                                                                                          | Why                                                            |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Package names `@certa/*`, `@certa-fx/sdk`, `@certa-fx/widget`, Python `certa`                                 | Published or pending on npm and PyPI; renaming breaks installs |
| SDK class `Certa`, `CertaError`, `CertaLockButton`, `<certa-lock-button>`, `certa-*` events and CSS variables | Public API of the SDKs and widget                              |
| `CERTA_*` environment variables                                                                               | Every deployment sets them                                     |
| Contract names and EIP-712 domains (`Certa LockManager`, `Certa WindowLockManager`)                           | Part of signatures checked by deployed contracts               |
| Headers `Certa-Signature`, `Certa-On-Behalf-Of`, `Certa-Organisation`                                         | API contract with partners' webhook receivers and clients      |
| Database names and roles, Redis keys, the `certa_session` cookie, Docker image names                          | Running infrastructure                                         |
| Code comments, internal plans and the history above                                                           | Not user-facing; history stays as written                      |
