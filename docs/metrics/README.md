# Testnet success metrics

`scripts/metrics` (package `@certa/metrics`) proves the owner's testnet success metrics against a
running Certa API: the hosted sandbox (`https://sandbox-api.13-140-25-211.sslip.io`) by default,
or any URL in `CERTA_API_URL`. Every script checks the chain itself (Arc testnet, the sandbox
deployment in `contracts/deployments/5042002-sandbox.json`), not only the API's answers, and
writes one JSON result per metric to `docs/metrics/results/`. `run-all.ts` runs them in order and
writes [`report.md`](report.md) and `report.json`: PASS / FAIL / SKIP per metric, figures and
timings, every failure with its reason, and explorer links for the transactions.

Keys and tokens are read from the environment only, never from the command line, and never
printed. A script whose settings are missing records SKIP with the reason.

## The metrics

| Metric (owner's wording)        | Script, result ids                                         | Target, and how it is checked                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Quote → lock → hedge → settle   | `soak` → `lifecycle`                                       | 100 locks of 1 USDC, alternating `sell_base` and `buy_base`, in batches under the pool's use cap; each time-travelled to maturity and settled by the keeper. Per lock: `LockSettled` for the locked amount, exactly that amount from Settlement to the receiver, the deposit back from escrow, no `PayoutOwed`, amounts at the locked rate (to the minor unit). 0 failures                       |
| Convert & pay                   | `convert-pay` → `convert-pay`                              | A lock whose `receiver` is a third party: the recipient's EURC rises by exactly the locked amount in the settle transaction; the customer's wallet gets none                                                                                                                                                                                                                                     |
| Cancel; walk away               | `cancel-default` → `cancel`, `default`                     | Cancel: the cost from the deposit first (escrow → pool), the rest of the deposit back, anything beyond the deposit pulled from the customer, as `LockManager.cancelLock` rules. Default: past maturity + grace without delivery, the keeper's `settleDefault` sends the whole deposit to the pool. Both: the API status and `lock.*` event; the hedge closed when `GET /v1/sandbox/hedge` exists |
| Pool deposit and withdrawal     | `pool` → `pool-withdrawal` (fork), `pool-live` (read-only) | On a local fork of Arc testnet with time travel: ERC-4626 shares exact to the unit, a claim refused before the 7-day notice (at 0 s and at 7 d − 60 s) and allowed at 7 d, paying `min(previewRedeem, assetsAtRequest × shares / requested)`. The live pool: notice 7 days, conversions as computed, at one pinned block                                                                         |
| Safety: per-lock limit          | `limits` → `limit-per-lock`                                | A $110K quote refused `LIMIT_EXCEEDED` with `detail.limit = PER_LOCK`; a $100K quote not refused for `PER_LOCK` (the small sandbox pool may refuse it for `POOL_UTILISATION`: reported)                                                                                                                                                                                                          |
| Safety: kill switch             | `kill-switch` → `kill-switch`                              | `RiskManager.pause()`: quotes refused `LIMIT_EXCEEDED` / `PAUSED`; a lock opened before the pause still settles (checked on the chain); `unpause()` always runs in a `finally`; quotes work again                                                                                                                                                                                                |
| Safety: pool use cap (60%)      | `limits` → `limit-utilisation`                             | From the pool's on-chain `totalAssets`, `reservedAssets` and LockManager's `reserveBps`, the largest notional the cap allows: quoted (not refused for utilisation), and one minor unit more refused `POOL_UTILISATION`. `METRICS_UTIL_FILL=1` also fills the pool with one lock and cancels it                                                                                                   |
| Speed: quote under 500 ms       | `speed` → `quote-latency`                                  | 40 quotes, one every 2.5 s: p50 / p95 from this machine, with the network round trip (`GET /v1/limits`) shown beside it                                                                                                                                                                                                                                                                          |
| Speed: lock confirmed under 2 s | `speed` → `lock-speed`; `soak` → `lock-confirmation`       | createLock submitted to its receipt, p95. Also the time until the API says `active`: for an `unsigned` lock that waits for the indexer (15 s polls); a `managed` lock is `active` with `confirmedAt` in the answer to `POST /v1/locks`                                                                                                                                                           |
| Webhooks delivered              | `soak` → `webhooks`                                        | Every `lock.created` and `lock.settled` of the soak delivered (status `succeeded` in `GET /v1/events/{id}/deliveries`), and with a local receiver each signature verified                                                                                                                                                                                                                        |
| SDK quickstarts run             | `sdks` → `sdk-quickstart-ts`, `sdk-quickstart-py`          | `docs/samples/quickstart/quickstart.ts` and `.py`, unchanged, to `Settled: lock.settled …`                                                                                                                                                                                                                                                                                                       |
| Flexible (window) locks         | `window-locks` → `window-locks`                            | A window lock drawn down early (25%), mid-window (40%) and settled at expiry, with sandbox time travel. Each part checked on the chain: amounts at the locked rate, the remainder, deposit and reserve shrinking by exactly that, escrow and pool agreeing, wallet balances with gas, payouts from WindowSettlement's float (not owed); then the API's drawdowns and `lock.drawdown` events      |
| Auto-hedging (hedge rules)      | `hedge-rules` → `hedge-rules`                              | A rule hedging 70% of a EURC payment due every minute (sandbox cadence) fires on schedule 3 times in a row: consecutive slots, each `ok` run its own lock for 70% of the payment (within 50 bps), maturing on the payment date and active on-chain. The rule is archived afterwards                                                                                                              |

## Settings

| Variable                                              | Used by                | What                                                                                                                                                                         |
| ----------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CERTA_API_URL`                                       | all                    | The API. Default the hosted sandbox                                                                                                                                          |
| `CERTA_API_KEY`                                       | all but `pool`, `sdks` | A sandbox key (`sk_test_…`) with every scope (a sandbox sign-up's key has them). The scripts make one KYB-approved customer for the wallet and reuse it                      |
| `METRICS_WALLET_PRIVATE_KEY`                          | all but `pool`, `sdks` | A test wallet on Arc testnet that signs its own locks (`unsigned`). No contract role. Funded as below                                                                        |
| `RISK_PRIVATE_KEY`                                    | `kill-switch`          | Holds `certa.role.RISK` or `certa.role.PAUSER` on the sandbox RiskManager, and a little USDC for gas                                                                         |
| `RISK_ADMIN_PRIVATE_KEY`                              | `kill-switch`          | Holds `DEFAULT_ADMIN_ROLE` on the sandbox RiskManager (`unpause` is admin-only): the sandbox deployer. May be the same key as `RISK_PRIVATE_KEY`                             |
| `CERTA_API_KEY_TS`, `CERTA_API_KEY_PY`                | `sdks`                 | Keys of two organisations whose faucet is unused today. Or `SDK_QUICKSTART_SIGNUP=1` to sign two up (`SDK_QUICKSTART_EMAIL`, default `metrics@example.com`)                  |
| `SOAK_LOCKS`, `SOAK_BATCH`                            | `soak`                 | Default 100 and 10                                                                                                                                                           |
| `SOAK_NOTIONAL_MINOR`                                 | `soak`                 | Default `1000000` (1 USDC)                                                                                                                                                   |
| `SOAK_QUOTES_PER_MINUTE`                              | `soak`                 | Default 25 (the API allows 30 a minute per customer)                                                                                                                         |
| `SOAK_SETTLE_TIMEOUT_S`                               | `soak`                 | How long a batch waits for the keeper, default 420                                                                                                                           |
| `SOAK_WEBHOOK_PUBLIC_URL`, `SOAK_WEBHOOK_PORT`        | `soak`                 | A public https URL of your own tunnel to this machine's port (default 8787): the script runs the receiver and verifies signatures. No public request bin is used             |
| `SOAK_WEBHOOK_URL`                                    | `soak`                 | Instead: a receiver you run elsewhere; only the delivery log is checked. Neither set: `webhooks` is skipped                                                                  |
| `METRICS_RECIPIENT_ADDRESS`                           | `convert-pay`          | The third party paid. Use a wallet you control so the EURC can be used again; unset, a fresh address is paid (under 1 EURC)                                                  |
| `METRICS_UTIL_FILL`                                   | `limits`               | `1`: also fill the pool to its cap with one lock and cancel it (see funds)                                                                                                   |
| `METRICS_SPEED_MANAGED_CUSTOMER_ID`                   | `speed`                | A customer of the same organisation with a Certa-held wallet holding 2 USDC or more: times one managed lock                                                                  |
| `SPEED_QUOTES`, `SPEED_QUOTE_GAP_MS`, `SPEED_LOCKS`   | `speed`                | Defaults 40, 2500, 3                                                                                                                                                         |
| `METRICS_ANVIL_BIN`, `METRICS_FORK_PORT`              | `pool`                 | Default `arc-anvil` (Arc's anvil, which knows the USDC precompile) and 8555                                                                                                  |
| `METRICS_RUN_ID`, `METRICS_OUT_DIR`                   | all                    | Name of the run (default the start time); where results go (default `docs/metrics/results`)                                                                                  |
| `WINDOW_PROOF_WALLET_KEY`, `WINDOW_PROOF_SIDE`        | `window-locks`         | A funded wallet that signs its own window lock (`unsigned`); unset, a managed sandbox wallet funded by the faucet. Side `sell_base` (default) or `buy_base`                  |
| `WINDOW_PROOF_NOTIONAL_MINOR`, `WINDOW_PROOF_TENOR_S` | `window-locks`         | Defaults 3000000 (3 USDC) and 604800 (a week). Also `WINDOW_PROOF_RPC_URL` and `WINDOW_PROOF_DEPLOYMENTS` (see the script)                                                   |
| `HEDGE_PROOF_AMOUNT_MINOR`, `HEDGE_PROOF_BPS`         | `hedge-rules`          | The EURC payment and the hedged share: defaults 4000000 (4 EURC) and 7000 (70%). Also `HEDGE_PROOF_EVERY_MINUTES`, `_RUNS`, `_TENOR_S`, `_TIMEOUT_S`                         |
| `METRICS_ONLY`, `METRICS_SKIP`, `METRICS_REPORT_DIR`  | `all`                  | Comma lists of script names (`limits,pool,speed,convert-pay,cancel-default,kill-switch,window-locks,hedge-rules,soak,sdks`); where `report.md` goes (default `docs/metrics`) |
| `CERTA_RPC_URL`, `METRICS_EXPLORER_URL`               | all                    | Override the RPC and the explorer in links                                                                                                                                   |

## Funds

Keep faucet use low: the scripts recycle. Every lock is taken to maturity so its deposit comes
back, and the soak alternates directions so the wallet gets back roughly what it delivers. Gas is
paid in USDC on Arc, from the same balance: keep 0.5 USDC spare.

| What                  | Minimum                                                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The metrics wallet    | 10 USDC and 5 EURC. The soak checks before it starts: a batch of 10 at 1 USDC needs about 6.5 USDC and 5 EURC at once. `speed` uses 3 × 1 USDC, `convert-pay` 1 USDC (its EURC goes to the recipient), `cancel-default` about 2.2 USDC (the default keeps one 0.05 USDC deposit) |
| Settlement's float    | At least 10 EURC available (FundSandbox's `fundFloat` step, default `SETTLEMENT_EURC_FLOAT_MINOR=10000000`), on top of what Settlement already owes. A short float defers payouts (`PayoutOwed`), which the soak counts as failures                                              |
| `METRICS_UTIL_FILL=1` | About 6% of the filler's notional in USDC, mostly refunded by the cancel (the filler is about 10 × the room under the cap: with a 40 USDC pool, about 240 USDC, so about 15 USDC)                                                                                                |
| `kill-switch`         | 1 USDC in the wallet, and gas (0.01 USDC) on the two role keys                                                                                                                                                                                                                   |
| `sdks`                | Nothing from you: each organisation takes one faucet grant (5 USDC) and locks 3 USDC; Settlement pays about 2.75 EURC each from its float                                                                                                                                        |
| `pool`                | Nothing on testnet: it runs on a local fork with a fresh account                                                                                                                                                                                                                 |
| `window-locks`        | WindowLockManager and WindowSettlement deployed, and WindowSettlement's float holding the receive token for the whole lock (3 USDC's worth of EURC by default). With a managed wallet, one faucet grant of the organisation                                                      |
| `hedge-rules`         | One faucet grant (the rule's managed customer), and a keeper running its `hedge-rules` job                                                                                                                                                                                       |

Get the wallet's first USDC and EURC from the faucet (`POST /v1/sandbox/faucet` with `wallet` set
to the metrics wallet and `eurc: true`; once a day per organisation) or from the deployer.

## Commands

Install once: `pnpm install`. Then, from the repository root:

```sh
export CERTA_API_URL=https://sandbox-api.13-140-25-211.sslip.io
export CERTA_API_KEY=sk_test_…               # from your shell or a git-ignored env file,
export METRICS_WALLET_PRIVATE_KEY=0x…        # never on the command line of a shared machine

pnpm --filter @certa/metrics limits          # 5a, 5c: quotes only
pnpm --filter @certa/metrics pool            # 4: a local fork (needs arc-anvil), plus reads
pnpm --filter @certa/metrics speed           # 6: 40 quotes, 3 locks
pnpm --filter @certa/metrics convert-pay     # 2
pnpm --filter @certa/metrics cancel-default  # 3: about 10 minutes (the default waits for the keeper)
RISK_PRIVATE_KEY=… RISK_ADMIN_PRIVATE_KEY=… pnpm --filter @certa/metrics kill-switch   # 5b
pnpm --filter @certa/metrics soak            # 1, 6, 7: 1 to 2 hours for 100 locks
CERTA_API_KEY_TS=… CERTA_API_KEY_PY=… pnpm --filter @certa/metrics sdks               # 8
pnpm --filter @certa/metrics window-locks    # window locks: early, mid-window, expiry
pnpm --filter @certa/metrics hedge-rules     # auto-hedging: 3 scheduled runs in a row (about 5 minutes)

pnpm --filter @certa/metrics all             # every one, then docs/metrics/report.md
```

On a fresh local stack (a local Arc chain, a database and the services of their own):
`scripts/metrics/window-locks-local.sh` and `scripts/metrics/hedge-rules-local.sh`; their
results go to their log folder, not `docs/metrics/results/`.

The scripts' own checks run offline: `pnpm --filter @certa/metrics test` (the contracts'
arithmetic, the report), `typecheck`, `lint`.

## Timed run checklist

Before:

1. The API under test has this change deployed (`GET /v1/events/{id}/deliveries` answers, and a
   managed lock has `confirmedAt`). Without it the webhook metric reads only what the receiver
   saw and the managed lock timing is reported as not available.
2. The keeper runs with its payouts job (`KEEPER_CLAIM_INTERVAL_S`, default 120) and settles
   every minute (`KEEPER_SETTLE_INTERVAL_S`, default 60); `GET /health` answers 200.
3. FundSandbox has run with `fundFloat` (owner, deployer key): Settlement's EURC
   `floatAvailable` is 10 EURC or more, and nothing is owed that cannot be claimed.
4. The wallet holds the funds above. `RiskManager.paused()` is false.
5. For the webhook metric, your tunnel is up and `SOAK_WEBHOOK_PUBLIC_URL` points at it.
6. Nobody else needs the sandbox for about ten minutes around `kill-switch`: while paused, no one
   can open a lock.
7. Pick a run id: `export METRICS_RUN_ID=timed-$(date -u +%Y%m%dT%H%MZ)`.

Run: `pnpm --filter @certa/metrics all` (about two hours with the default 100 locks). Run it in
`tmux` or `screen`: closing the terminal stops it, and `kill-switch` unpauses in its `finally`
only if the process is still alive. If it is ever interrupted while paused, unpause with the admin
key at once.

After:

1. Read `docs/metrics/report.md`: every row PASS, or each FAIL and SKIP explained. Open a few
   explorer links.
2. `RiskManager.paused()` is false; Settlement owes nothing (`totalClaimable` 0 for USDC and EURC)
   or the payouts job has claimed it.
3. Commit `docs/metrics/report.md`, `report.json` and `results/` with the run id in the message.
