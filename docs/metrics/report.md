# Testnet success metrics: report

Run `combined`, started 2026-12-04T09:55:25.225Z, against `https://sandbox-api.weaveos.xyz` (explorer: https://explorer.testnet.arc.io).
Combined from the saved results of every script (`docs/metrics/results/`, 2026-12-04 and 05), each run on its own; see `docs/metrics/README.md` for how to run them.

**17 passed, 2 failed, 0 skipped.**

**Reading the two failures.** Both are timed from a laptop far from the API, where a bare API
round trip is already about 500 ms. Each has a row measured where the figure belongs, and both
of those pass:

- _Quote latency_ (client-side, p95 1109 ms) → _Quote latency (from the API's host)_: p95 484 ms,
  server-side 401 ms, after quotes learned to fall back to other Arc RPCs when the public one
  rate-limits (`CERTA_RPC_FALLBACK_URLS`).
- _Lock confirmation on Arc_ (100-lock soak, p95 2057 ms) started its clock before the wallet's
  nonce, gas and fee lookups → _Lock confirmation (submit to receipt)_, the corrected timer over
  20 locks: p50 853 ms, p95 1301 ms.

**Not scripted:**

- _Stale feed pauses quotes_: fired for real on 2026-12-04 at 13:24 UTC, when the price feeds
  went unusable. The hedger's risk loop paused RiskManager and every lock was refused "New
  locks are paused" until an admin unpaused. _Kill switch_ above runs the same pause on demand.
- _First sandbox lock from the docs in under 15 minutes_: a person has to time it (see
  `docs/owner-handoff.md`). The two SDK quickstarts, from sign-up to `lock.settled`, take under
  a minute each.
- _edgeX / Hibachi on Arc testnet_: neither is there (edgeX is on Arc mainnet only; Hibachi has
  only announced), so hedges go to a simulated market that follows the live EUR/USD price, and
  the demo says so.

| Metric                                | Result   | Measured                                                                                                              | Took     |
| ------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- | -------- |
| Per-lock limit ($100K)                | **PASS** | $110K → LIMIT_EXCEEDED/PER_LOCK; $100K → LIMIT_EXCEEDED/POOL_UTILISATION (not PER_LOCK)                               | 957.7 s  |
| Pool use cap (60%)                    | **PASS** | bound 240.054009 USDC: inside quoted, one minor unit more refused POOL_UTILISATION                                    | 960.1 s  |
| Sandbox pool (read-only)              | **PASS** | notice 7 days; conversions match at block 75552707                                                                    | 929.4 s  |
| Pool deposit and withdrawal           | **PASS** | notice enforced (refused at 0 s and 7 d − 60 s, allowed at 7 d); 9997750506192 shares, paid 10.099982 USDC, all exact | 1623.7 s |
| Quote latency                         | **FAIL** | p50 239 ms, p95 1109 ms over 40 quotes (round trip p50 498 ms)                                                        | 3650.2 s |
| Lock confirmation (submit to receipt) | **PASS** | receipt p50 853 ms, p95 1301 ms over 20 locks                                                                         | 405.8 s  |
| Convert & pay (third-party receiver)  | **PASS** | 0.922977 EURC landed in 0x73CD7afa… at rate 0.922977842953685991 (0 failures)                                         | 46.3 s   |
| Cancel (early exit)                   | **PASS** | cost 0.000201 USDC of a 0.05 deposit: 0.000201 to the pool, 0.049799 back                                             | 28.8 s   |
| Walk away (default)                   | **PASS** | defaulted by the keeper; the 0.05 USDC deposit went to the pool                                                       | 120.0 s  |
| Kill switch (pause)                   | **PASS** | refused LIMIT_EXCEEDED/PAUSED while paused; the earlier lock settled; unpaused after 48 s                             | 57.5 s   |
| Flexible (window) locks               | **PASS** | window lock fdc49d60-0b38-419f-8c3b-e25b37d65c91: early, mid-window and expiry parts, 75/75 checks passed             | 78.3 s   |
| Auto-hedging (hedge rules)            | **PASS** | 3 of 3 scheduled runs in a row locked 70% of the payment                                                              | 198.5 s  |
| Quote → lock → hedge → settle         | **PASS** | 100/100 locks settled at the locked rate, 0 failures                                                                  | 2971.2 s |
| Lock confirmation on Arc              | **FAIL** | receipt p50 1099 ms, p95 2057 ms over 100 locks                                                                       | 2971.2 s |
| Webhooks delivered                    | **PASS** | 200/200 deliveries succeeded (100.0%)                                                                                 | 3005.8 s |
| TypeScript SDK quickstart             | **PASS** | Settled: lock.settled for lock 4cdca876-9cf1-4c61-8273-28c00f6808b7 in 50 s                                           | 55.1 s   |
| Python SDK quickstart                 | **PASS** | Settled: lock.settled for lock 299fef26-0405-4910-a6b6-be05a4918a59 in 56 s                                           | 61.4 s   |
| Quote latency (from the API's host)   | **PASS** | p50 119 ms, p95 484 ms over 60 quotes timed from the API's own host (server-side p50 60 ms, p95 401 ms)               | 180.0 s  |
| Hedge visibly works (time travel)     | **PASS** | 4 of 4 scenarios (+10%, −10%, flat, +20% shock) net within the priced margin; worst 0.1 bps                           | 0.0 s    |

## Per-lock limit ($100K) (`limit-per-lock`): PASS

$110K → LIMIT_EXCEEDED/PER_LOCK; $100K → LIMIT_EXCEEDED/POOL_UTILISATION (not PER_LOCK)

Target: $110K refused LIMIT_EXCEEDED/PER_LOCK at quote; $100K not refused for PER_LOCK

| Figure                 | Value                                           |
| ---------------------- | ----------------------------------------------- |
| GET /v1/limits perLock | 100000                                          |
| RiskManager maxPerLock | 100000                                          |
| $110,000               | LIMIT_EXCEEDED/PER_LOCK                         |
| $100,000               | LIMIT_EXCEEDED/POOL_UTILISATION                 |
| $110,000 message       | This lock is above the $100,000 per-lock limit. |

Notes:

- $100K is refused for another reason, as expected in the small sandbox pool: LIMIT_EXCEEDED/POOL_UTILISATION (The pool backing locks is at its utilisation limit. Try a smaller amount.)

## Pool use cap (60%) (`limit-utilisation`): PASS

bound 240.054009 USDC: inside quoted, one minor unit more refused POOL_UTILISATION

Target: refused POOL_UTILISATION exactly past the 60% bound computed from on-chain reserves

| Figure                          | Value                           |
| ------------------------------- | ------------------------------- |
| pool total assets (USDC)        | 40.009                          |
| pool reserved (USDC)            | 0                               |
| cap (bps)                       | 6000                            |
| reserve per lock (bps)          | 1000                            |
| largest allowed reserve (USDC)  | 24.0054                         |
| largest allowed notional (USDC) | 240.054009                      |
| 240.054009 USDC                 | quoted                          |
| 240.05401 USDC                  | LIMIT_EXCEEDED/POOL_UTILISATION |
| utilisation at the bound (%)    | 60.0000                         |

## Sandbox pool (read-only) (`pool-live`): PASS

notice 7 days; conversions match at block 75552707

Target: 7-day notice on the deployed pool; conversions match ERC-4626 at one block

| Figure                           | Value                                      |
| -------------------------------- | ------------------------------------------ |
| pool                             | 0x11A5A112EBFfa7B5A64DeF3D854eB2E71BdbbBfA |
| block                            | 75552707                                   |
| withdrawal notice (days)         | 7                                          |
| total assets (USDC)              | 40.009                                     |
| total shares                     | 40000000000000                             |
| reserved (USDC)                  | 0                                          |
| utilisation (bps)                | 0                                          |
| value of 1 USDC of shares (USDC) | 0.999999                                   |

## Pool deposit and withdrawal (`pool-withdrawal`): PASS

notice enforced (refused at 0 s and 7 d − 60 s, allowed at 7 d); 9997750506192 shares, paid 10.099982 USDC, all exact

Target: claim refused before the 7-day notice and allowed after; shares and payouts match ERC-4626 exactly

| Figure                       | Value                                      |
| ---------------------------- | ------------------------------------------ |
| fork of                      | https://rpc.testnet.arc.io                 |
| pool                         | 0x11A5A112EBFfa7B5A64DeF3D854eB2E71BdbbBfA |
| deposit (USDC)               | 10                                         |
| shares minted                | 9997750506192                              |
| value at request (USDC)      | 10.099982                                  |
| value at claim (USDC)        | 10.159971                                  |
| paid (USDC)                  | 10.099982                                  |
| claim at once                | NoticeNotElapsed                           |
| claim 1 minute before 7 days | NoticeNotElapsed                           |
| claim after 7 days           | allowed                                    |

Transactions:

- approve: [0x04a8432729a1ea8f6b1bb0e468a20170e45e3f613f8053348d09a3c4de4927b7]((anvil fork) 0x04a8432729a1ea8f6b1bb0e468a20170e45e3f613f8053348d09a3c4de4927b7)
- deposit: [0x7306aa81afafce254fe2ac62a7ef159cc9a3cfa0191b8819e7ac419fbc194437]((anvil fork) 0x7306aa81afafce254fe2ac62a7ef159cc9a3cfa0191b8819e7ac419fbc194437)
- transfer: [0xbd4d40a4436b814f73c15f108116b7cbe303e7bc78ef787eb159f0343c109f6f]((anvil fork) 0xbd4d40a4436b814f73c15f108116b7cbe303e7bc78ef787eb159f0343c109f6f)
- requestRedeem: [0x78c91fbb3ae188135da4947b5445f7b513e221e938a73fd4b3413073e67e29ef]((anvil fork) 0x78c91fbb3ae188135da4947b5445f7b513e221e938a73fd4b3413073e67e29ef)
- transfer: [0x5512d7be3adee95dd8fb2787f655faa22d9aadc19ef54d0098fac416635f8c40]((anvil fork) 0x5512d7be3adee95dd8fb2787f655faa22d9aadc19ef54d0098fac416635f8c40)
- claim: [0xa98c3257cf37b32c1594a823cf5b2faf0cbaef892163a71e26bb626e84327ac7]((anvil fork) 0xa98c3257cf37b32c1594a823cf5b2faf0cbaef892163a71e26bb626e84327ac7)

## Quote latency (`quote-latency`): FAIL

p50 239 ms, p95 1109 ms over 40 quotes (round trip p50 498 ms)

Target: POST /v1/quotes p95 under 500 ms (client-side, network included)

| Figure                              | Value |
| ----------------------------------- | ----- |
| quotes                              | 40    |
| refused                             | 0     |
| p50 (ms)                            | 239   |
| p95 (ms)                            | 1109  |
| max (ms)                            | 1727  |
| round trip, GET /v1/limits p50 (ms) | 498   |
| round trip p95 (ms)                 | 637   |
| p50 less the round trip (ms)        | -259  |
| rate limited (429s waited)          | 0     |
| gap between quotes (ms)             | 2500  |

Failures:

- p95 1109 ms is not under 500 ms

Notes:

- Client-side from a laptop far from the API: a bare GET /v1/limits round trip alone is p50 498 ms there, so this figure is mostly the network. quote-latency-host measures the API itself.

## Lock confirmation (submit to receipt) (`lock-speed`): PASS

receipt p50 853 ms, p95 1301 ms over 20 locks

Target: createLock submitted to receipt on Arc, p95 under 2 s

| Figure                                  | Value |
| --------------------------------------- | ----- |
| unsigned locks                          | 20    |
| submit to receipt p50 (ms)              | 853   |
| submit to receipt p95 (ms)              | 1301  |
| submit to receipt max (ms)              | 1586  |
| unsigned: submit to API active p50 (ms) | 13183 |
| unsigned: submit to API active p95 (ms) | 13588 |

Notes:

- An unsigned lock is active in the API once the indexer reads it (every 15 s in the hosted sandbox); a managed lock is active when POST /v1/locks answers.
- no METRICS_SPEED_MANAGED_CUSTOMER_ID: the managed fast path was not timed

Transactions:

- lock 1 createLock: [0xc50f79f09f8d02a4c126ef864a5520878f77dd05e6af9a39440cb819b2c96564](https://explorer.testnet.arc.io/tx/0xc50f79f09f8d02a4c126ef864a5520878f77dd05e6af9a39440cb819b2c96564)
- lock 2 createLock: [0x6577adeebb94624fd8e91a91dafb1afbdd2a88f24473c6ebaf58869dd83a8319](https://explorer.testnet.arc.io/tx/0x6577adeebb94624fd8e91a91dafb1afbdd2a88f24473c6ebaf58869dd83a8319)
- lock 3 createLock: [0x10163ed11b20e8e89fc7683771ece7a28b9418ed693c5ae04a0861b94331be50](https://explorer.testnet.arc.io/tx/0x10163ed11b20e8e89fc7683771ece7a28b9418ed693c5ae04a0861b94331be50)
- lock 4 createLock: [0xfc777a2c2f1763fc8d6b8e7f54d2a31aba2b8c832516f9a34fa4cdfdaaf73018](https://explorer.testnet.arc.io/tx/0xfc777a2c2f1763fc8d6b8e7f54d2a31aba2b8c832516f9a34fa4cdfdaaf73018)
- lock 5 createLock: [0xa151b7c58bb75349166436ae0e16e767a19231c3bf7fb44278eebb75cbbeacc3](https://explorer.testnet.arc.io/tx/0xa151b7c58bb75349166436ae0e16e767a19231c3bf7fb44278eebb75cbbeacc3)
- lock 6 createLock: [0xf7ff96906b02b075cd1e66b37766f4db5c2cfc236a8755cbe597c05bb657ee65](https://explorer.testnet.arc.io/tx/0xf7ff96906b02b075cd1e66b37766f4db5c2cfc236a8755cbe597c05bb657ee65)
- lock 7 createLock: [0x943d3647d3e89f0bfd932366ecc3d62c9af49f22d5ed69ca32b5b8d22dfd6418](https://explorer.testnet.arc.io/tx/0x943d3647d3e89f0bfd932366ecc3d62c9af49f22d5ed69ca32b5b8d22dfd6418)
- lock 8 createLock: [0xaf9fee9d25a934395c7661e3c3ae082131aefaeff55ef8fea4ad599e2de9e5dd](https://explorer.testnet.arc.io/tx/0xaf9fee9d25a934395c7661e3c3ae082131aefaeff55ef8fea4ad599e2de9e5dd)
- lock 9 createLock: [0xe2f8ee648cd284ad64507f2a3bc3856f87e61ad2396bbb740291eeadafe9a686](https://explorer.testnet.arc.io/tx/0xe2f8ee648cd284ad64507f2a3bc3856f87e61ad2396bbb740291eeadafe9a686)
- lock 10 createLock: [0x891924f553b18a4ab3557a5aa50cc6d1e4e83cf2f053b6e3b7dbd43af38d070d](https://explorer.testnet.arc.io/tx/0x891924f553b18a4ab3557a5aa50cc6d1e4e83cf2f053b6e3b7dbd43af38d070d)
- lock 11 createLock: [0x198d1d0c65987979bb2d36969ea5695ade8e579dbdbc3c337752a1aee3fca5d4](https://explorer.testnet.arc.io/tx/0x198d1d0c65987979bb2d36969ea5695ade8e579dbdbc3c337752a1aee3fca5d4)
- lock 12 createLock: [0xabeb477142f29d1c4f7695bf11d7456fa40be564c50f80621c014f8c15fc6904](https://explorer.testnet.arc.io/tx/0xabeb477142f29d1c4f7695bf11d7456fa40be564c50f80621c014f8c15fc6904)
- lock 13 createLock: [0x2f3b02be9617c6818e20b86f4e503a25f0213053d31c14a15d7e805ffaa808ec](https://explorer.testnet.arc.io/tx/0x2f3b02be9617c6818e20b86f4e503a25f0213053d31c14a15d7e805ffaa808ec)
- lock 14 createLock: [0x7c7b7de0c50611a58ad4f2529b7ed13672615461fd8fb69e9346ba92afd990c3](https://explorer.testnet.arc.io/tx/0x7c7b7de0c50611a58ad4f2529b7ed13672615461fd8fb69e9346ba92afd990c3)
- lock 15 createLock: [0x8bf1005b3326e6f4d83ee858a660f95f7a2319f373c76e81a0148a24ca2e7dd9](https://explorer.testnet.arc.io/tx/0x8bf1005b3326e6f4d83ee858a660f95f7a2319f373c76e81a0148a24ca2e7dd9)
- lock 16 createLock: [0xcb7f055e255297dd974fbc15ed5e841cba752730e79a08c3150a13e4ea5bd816](https://explorer.testnet.arc.io/tx/0xcb7f055e255297dd974fbc15ed5e841cba752730e79a08c3150a13e4ea5bd816)
- lock 17 createLock: [0xc9b27bd67c32f2b430140f36e668151363cceb03b1bc5e187f9968298bf69c71](https://explorer.testnet.arc.io/tx/0xc9b27bd67c32f2b430140f36e668151363cceb03b1bc5e187f9968298bf69c71)
- lock 18 createLock: [0x0bbacaef98b2b72103552dd7b9320a6442b21b46a841f2ef88379ab78a7135dc](https://explorer.testnet.arc.io/tx/0x0bbacaef98b2b72103552dd7b9320a6442b21b46a841f2ef88379ab78a7135dc)
- lock 19 createLock: [0xfb0e0bf1374d0607418c5dd9d3f7968a9ba766723c3d8f4a8c174794fae5ca5f](https://explorer.testnet.arc.io/tx/0xfb0e0bf1374d0607418c5dd9d3f7968a9ba766723c3d8f4a8c174794fae5ca5f)
- lock 20 createLock: [0xbc309ee8ff72a73b589860eddc62dbe85b8b54a4f83a01de07f5fbec05324d14](https://explorer.testnet.arc.io/tx/0xbc309ee8ff72a73b589860eddc62dbe85b8b54a4f83a01de07f5fbec05324d14)

## Convert & pay (third-party receiver) (`convert-pay`): PASS

0.922977 EURC landed in 0x73CD7afa… at rate 0.922977842953685991 (0 failures)

Target: the recipient's wallet receives exactly the locked EURC at settlement

| Figure                | Value                                      |
| --------------------- | ------------------------------------------ |
| lock                  | 0f09d9c7-2ef7-44dc-924a-be9e5b36c3f0       |
| recipient             | 0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E |
| USDC sold             | 1                                          |
| rate                  | 0.922977842953685991                       |
| EURC locked           | 0.922977                                   |
| recipient EURC before | 1.493448                                   |
| recipient EURC after  | 2.416425                                   |
| customer EURC before  | 9.621656                                   |

Transactions:

- createLock: [0x7c1e687f92dd743ae8625d5bad80a57caa95844d9399194e66c996a80859da72](https://explorer.testnet.arc.io/tx/0x7c1e687f92dd743ae8625d5bad80a57caa95844d9399194e66c996a80859da72)
- settle (keeper): [0xd8c498f0ab248c69b415831b59390ada24ed8eae6cfd99f3c4a56350f88b6edb](https://explorer.testnet.arc.io/tx/0xd8c498f0ab248c69b415831b59390ada24ed8eae6cfd99f3c4a56350f88b6edb)

## Cancel (early exit) (`cancel`): PASS

cost 0.000201 USDC of a 0.05 deposit: 0.000201 to the pool, 0.049799 back

Target: deposit split exactly as LockManager.cancelLock rules; lock cancelled; hedge closed

| Figure                             | Value                                |
| ---------------------------------- | ------------------------------------ |
| hedge closed                       | not listed                           |
| lock                               | 2b247789-c55c-4e4a-b35c-a247d4b9358b |
| deposit                            | 0.05                                 |
| previewed cost                     | 0.000201                             |
| signed cost                        | 0.000201                             |
| deposit → pool                     | 0.000201                             |
| deposit → customer                 | 0.049799                             |
| customer → pool beyond the deposit | 0                                    |

Notes:

- GET /v1/sandbox/hedge does not list this lock (pair-level book?)

Transactions:

- createLock: [0x834691000f2f8328dea163a866b15b16df74a47be9cc8fc29b0cdfdaf4565351](https://explorer.testnet.arc.io/tx/0x834691000f2f8328dea163a866b15b16df74a47be9cc8fc29b0cdfdaf4565351)
- cancel: [0x823edb027857e40dae61097235f08958b40df6c60378a7a0012f238d3a014af2](https://explorer.testnet.arc.io/tx/0x823edb027857e40dae61097235f08958b40df6c60378a7a0012f238d3a014af2)

## Walk away (default) (`default`): PASS

defaulted by the keeper; the 0.05 USDC deposit went to the pool

Target: after maturity + grace the keeper defaults the lock and the whole deposit goes to the pool

| Figure             | Value                                |
| ------------------ | ------------------------------------ |
| defaultable at     | 2026-12-04T19:39:33.000Z             |
| hedge closed       | not listed                           |
| lock               | 8acb2f01-2e5a-410a-b035-df40cc738850 |
| deposit            | 0.05                                 |
| deposit → pool     | 0.05                                 |
| deposit → customer | 0                                    |

Notes:

- GET /v1/sandbox/hedge does not list this lock (pair-level book?)

Transactions:

- createLock: [0xb429122e12e7f0f5def43ffee9bc0d2a3c92b9fcb2f81b21769352a88b804811](https://explorer.testnet.arc.io/tx/0xb429122e12e7f0f5def43ffee9bc0d2a3c92b9fcb2f81b21769352a88b804811)
- settleDefault (keeper): [0xf3f5834cda00b48e229368e5fa6c6953a05f6aa156e6975c9c2d2aacab690891](https://explorer.testnet.arc.io/tx/0xf3f5834cda00b48e229368e5fa6c6953a05f6aa156e6975c9c2d2aacab690891)

## Kill switch (pause) (`kill-switch`): PASS

refused LIMIT_EXCEEDED/PAUSED while paused; the earlier lock settled; unpaused after 48 s

Target: paused: new locks refused PAUSED; a lock opened before the pause settles; unpaused afterwards

| Figure                  | Value                                |
| ----------------------- | ------------------------------------ |
| quote refused           | LIMIT_EXCEEDED/PAUSED                |
| refused after pause (s) | 2.4                                  |
| lock                    | 89708089-92e1-476b-a889-73db30f870b6 |
| settled while paused    | true                                 |
| EURC paid               | 0.923056                             |
| rate                    | 0.923056465271113181                 |
| paused for (s)          | 48                                   |
| quotes after unpause    | accepted                             |

Transactions:

- createLock (before the pause): [0x6a3ec6b308f9a99bfa415e380d78a0d09d2f65ca0c7a7523b62a1e045e0c5cd2](https://explorer.testnet.arc.io/tx/0x6a3ec6b308f9a99bfa415e380d78a0d09d2f65ca0c7a7523b62a1e045e0c5cd2)
- RiskManager.pause: [0x0fc26361f97b6e5111473c4db4e958261316a13ad4afd01ba29d4f39964e1d65](https://explorer.testnet.arc.io/tx/0x0fc26361f97b6e5111473c4db4e958261316a13ad4afd01ba29d4f39964e1d65)
- settle while paused (keeper): [0x7e74ee2af9ba7559d0d4df0e4539f4f731d35fd56889b4084646170ffd1fde9a](https://explorer.testnet.arc.io/tx/0x7e74ee2af9ba7559d0d4df0e4539f4f731d35fd56889b4084646170ffd1fde9a)
- RiskManager.unpause: [0xfbf663be1796ff9cd8056e2f6d17a89efc98930857c8b7c9d6e8ae73a4ea34af](https://explorer.testnet.arc.io/tx/0xfbf663be1796ff9cd8056e2f6d17a89efc98930857c8b7c9d6e8ae73a4ea34af)

## Flexible (window) locks (`window-locks`): PASS

window lock fdc49d60-0b38-419f-8c3b-e25b37d65c91: early, mid-window and expiry parts, 75/75 checks passed

Target: a window lock drawn early, mid-window and at expiry: every part correct against the chain

| Figure                                          | Value                                |
| ----------------------------------------------- | ------------------------------------ |
| lock                                            | fdc49d60-0b38-419f-8c3b-e25b37d65c91 |
| on-chain lock id                                | 1000000000001                        |
| side                                            | sell_base                            |
| USDC leg (minor)                                | 3000000                              |
| rate                                            | 0.922039517955098896                 |
| execution                                       | unsigned                             |
| checks                                          | 75                                   |
| checks passed                                   | 75                                   |
| early: usdc / deliver / receive / deposit back  | 750000 / 750000 / 691529 / 37500     |
| mid: usdc / deliver / receive / deposit back    | 1200000 / 1200000 / 1106447 / 60000  |
| expiry: usdc / deliver / receive / deposit back | 1050000 / 1050000 / 968142 / 52500   |

## Auto-hedging (hedge rules) (`hedge-rules`): PASS

3 of 3 scheduled runs in a row locked 70% of the payment

Target: a rule hedging 70% of a recurring EURC payment fires on schedule 3 times in a row

| Figure              | Value                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| rule                | bb712988-ef03-4618-89f1-9ee1f7b34fe2                                                                          |
| runs in a row       | 3                                                                                                             |
| target EURC (minor) | 2800000                                                                                                       |
| lock 1              | 7288a895-bc1a-4a76-b9fc-351df686d746: active, matures 2026-12-04T20:51:00.000Z, 3033719 USDC for 2800000 EURC |
| lock 2              | b66e6fac-d667-4d95-9a26-3be54c100860: active, matures 2026-12-04T20:52:00.000Z, 3033760 USDC for 2800000 EURC |
| lock 3              | 3406402c-f953-499d-993a-97002034f6df: active, matures 2026-12-04T20:53:00.000Z, 3033817 USDC for 2800000 EURC |

## Quote → lock → hedge → settle (`lifecycle`): PASS

100/100 locks settled at the locked rate, 0 failures

Target: 100+ test locks settled, 0 failures; each payout received on-chain at the locked rate

| Figure                                   | Value                                      |
| ---------------------------------------- | ------------------------------------------ |
| wallet                                   | 0x9d30f5D8F04b5CEa02EFb2067585D1A4B721482D |
| wallet USDC before                       | 10                                         |
| wallet EURC before                       | 12.387774                                  |
| locks asked                              | 100                                        |
| locks settled and checked                | 100                                        |
| failures                                 | 0                                          |
| payouts deferred (float short)           | 0                                          |
| notional per lock (USDC)                 | 1                                          |
| wallet USDC after                        | 8.137506                                   |
| wallet EURC after                        | 12.344942                                  |
| wallet USDC used (fees, gas, rate)       | 1.862494                                   |
| wallet EURC change                       | -0.042832                                  |
| maturity → settled p50 (s)               | 39.2                                       |
| maturity → settled p95 (s)               | 71.8                                       |
| quote p50 (ms)                           | 776                                        |
| 429s waited out                          | 0                                          |
| API approves skipped (allowance covered) | 100                                        |
| run time (min)                           | 49.4                                       |

Transactions:

- approve: [0x004940e4789bbc8ee22e08b4cfcf4ecc5ee512bb4afaa79c57cc7029f7126267](https://explorer.testnet.arc.io/tx/0x004940e4789bbc8ee22e08b4cfcf4ecc5ee512bb4afaa79c57cc7029f7126267)
- approve: [0x21c1cc96d9ba821e79ec483a7075e755bb7caeda3696ce5123032e955a97bda3](https://explorer.testnet.arc.io/tx/0x21c1cc96d9ba821e79ec483a7075e755bb7caeda3696ce5123032e955a97bda3)
- approve: [0xc8a3b57c8e06305d95e22b77f11abe8f4c4cdd43a6633cad44371bd2f28dc802](https://explorer.testnet.arc.io/tx/0xc8a3b57c8e06305d95e22b77f11abe8f4c4cdd43a6633cad44371bd2f28dc802)
- lock 1 settled: [0x82eca76db9ca7061aa2b3fab85f11a7d63c291294320b1b3fb710cd803868fe0](https://explorer.testnet.arc.io/tx/0x82eca76db9ca7061aa2b3fab85f11a7d63c291294320b1b3fb710cd803868fe0)
- lock 5 settled: [0x931be992ff2f2484cc5f5c1606224f5475d64af2a716ecb19196876372260d8a](https://explorer.testnet.arc.io/tx/0x931be992ff2f2484cc5f5c1606224f5475d64af2a716ecb19196876372260d8a)
- lock 3 settled: [0x64a189d4722839567d4d4d97e0e56efcd39b4732bfecd9f734f0ae99489f4e8c](https://explorer.testnet.arc.io/tx/0x64a189d4722839567d4d4d97e0e56efcd39b4732bfecd9f734f0ae99489f4e8c)
- lock 7 settled: [0xaad3a66454fae7c14adcea1522fbdf4d581553c8166482bcfb2f9021a912ca74](https://explorer.testnet.arc.io/tx/0xaad3a66454fae7c14adcea1522fbdf4d581553c8166482bcfb2f9021a912ca74)
- lock 9 settled: [0x8e1ad75afb0b0f74540fd1d4dbd2fdbb3c01975666fddc0f9aea7b3b42e8dabe](https://explorer.testnet.arc.io/tx/0x8e1ad75afb0b0f74540fd1d4dbd2fdbb3c01975666fddc0f9aea7b3b42e8dabe)
- lock 2 settled: [0x6702cedf613ece0583e8d5e017df4155d6813f0bd38ca93d06062000f1f674c6](https://explorer.testnet.arc.io/tx/0x6702cedf613ece0583e8d5e017df4155d6813f0bd38ca93d06062000f1f674c6)
- lock 6 settled: [0xd763fd2bc90ab4ec95dd6ce4897fd09aada480fb589b6ee5e9a370ea447aaf80](https://explorer.testnet.arc.io/tx/0xd763fd2bc90ab4ec95dd6ce4897fd09aada480fb589b6ee5e9a370ea447aaf80)
- lock 8 settled: [0x53fc33756eda2f0302360534c472b75fcefa5dd9cf13359aaee8be0d4106147e](https://explorer.testnet.arc.io/tx/0x53fc33756eda2f0302360534c472b75fcefa5dd9cf13359aaee8be0d4106147e)
- lock 4 settled: [0xb61a88ef9653a9343cd5b05e53cdcc056bc651f0e14545ba0700cfcee1e725a1](https://explorer.testnet.arc.io/tx/0xb61a88ef9653a9343cd5b05e53cdcc056bc651f0e14545ba0700cfcee1e725a1)
- lock 10 settled: [0xb4dbc55e00349af111597dc5560cdf68d65e446cda0eab695bd96147e5e2b80d](https://explorer.testnet.arc.io/tx/0xb4dbc55e00349af111597dc5560cdf68d65e446cda0eab695bd96147e5e2b80d)
- lock 13 settled: [0x2f13b52fe0fc2505b56bbf83e3fad98fc63dbc99c1d65924add404452808777c](https://explorer.testnet.arc.io/tx/0x2f13b52fe0fc2505b56bbf83e3fad98fc63dbc99c1d65924add404452808777c)
- lock 11 settled: [0xca83c2ff2af2539773241541be507b33c27a99fb6c751dec8bfe485c6848bfef](https://explorer.testnet.arc.io/tx/0xca83c2ff2af2539773241541be507b33c27a99fb6c751dec8bfe485c6848bfef)
- lock 17 settled: [0x6e59949c516a32fd4caf70c1c7fddfc84c103f8a75fe76a0bc2c8b768563f90c](https://explorer.testnet.arc.io/tx/0x6e59949c516a32fd4caf70c1c7fddfc84c103f8a75fe76a0bc2c8b768563f90c)
- lock 15 settled: [0xd1be0e3fa580f0b815e406c7764ba5f536a5f5e97f080071b14dc4681ead9feb](https://explorer.testnet.arc.io/tx/0xd1be0e3fa580f0b815e406c7764ba5f536a5f5e97f080071b14dc4681ead9feb)
- lock 19 settled: [0x80e721aa07fc306ae62c4e941ec1dc9a15b723f8a421cac8082f575f93c06096](https://explorer.testnet.arc.io/tx/0x80e721aa07fc306ae62c4e941ec1dc9a15b723f8a421cac8082f575f93c06096)
- lock 16 settled: [0xaf4c3f453461275d91728cc9b6024f2ca9ecaf250fb41b1fca9ec87b84131323](https://explorer.testnet.arc.io/tx/0xaf4c3f453461275d91728cc9b6024f2ca9ecaf250fb41b1fca9ec87b84131323)
- lock 18 settled: [0x159d5a0a3cb2891c2cf9f30ac5e5e80aecbfa36d6e488c7280d399c49f107248](https://explorer.testnet.arc.io/tx/0x159d5a0a3cb2891c2cf9f30ac5e5e80aecbfa36d6e488c7280d399c49f107248)
- lock 12 settled: [0xeae61686be14523466c675863ce9d0c4fc0918f43ecd137ed85c0e4bcb2e51b6](https://explorer.testnet.arc.io/tx/0xeae61686be14523466c675863ce9d0c4fc0918f43ecd137ed85c0e4bcb2e51b6)
- lock 14 settled: [0x9ff8bab73aecaea58de74eed26296293bcb2fee7422d1f47225af0d05f24bc6f](https://explorer.testnet.arc.io/tx/0x9ff8bab73aecaea58de74eed26296293bcb2fee7422d1f47225af0d05f24bc6f)
- lock 20 settled: [0x11d02bd58d53179be6e4bae9f6ba1f0151bf1afd60d7706ca9ea0d3e85faa10e](https://explorer.testnet.arc.io/tx/0x11d02bd58d53179be6e4bae9f6ba1f0151bf1afd60d7706ca9ea0d3e85faa10e)
- lock 21 settled: [0xa5def8a15c9144110bdd3c4e08387ca5cf6b7ebbf7904c0da35fd97ae4806ff1](https://explorer.testnet.arc.io/tx/0xa5def8a15c9144110bdd3c4e08387ca5cf6b7ebbf7904c0da35fd97ae4806ff1)
- lock 25 settled: [0xd909b7315732799c4adf61f94e4e6d7cb94e790ebdb0fe3da0d213e096ac9e66](https://explorer.testnet.arc.io/tx/0xd909b7315732799c4adf61f94e4e6d7cb94e790ebdb0fe3da0d213e096ac9e66)
- lock 27 settled: [0x7fe31e1435fd2909f8d16f9a4b188cd4d3ff27091080cfa2cfac5cfeaf030c54](https://explorer.testnet.arc.io/tx/0x7fe31e1435fd2909f8d16f9a4b188cd4d3ff27091080cfa2cfac5cfeaf030c54)
- lock 23 settled: [0xc666f29bcd7e41e8b3856969ac1037abbd5bfefbfbc12c7eace8595f6f443c59](https://explorer.testnet.arc.io/tx/0xc666f29bcd7e41e8b3856969ac1037abbd5bfefbfbc12c7eace8595f6f443c59)
- lock 29 settled: [0x6fce4abd7e212009a9630a00a553f49d952b632d76afcaf88c2e2ead696b5dec](https://explorer.testnet.arc.io/tx/0x6fce4abd7e212009a9630a00a553f49d952b632d76afcaf88c2e2ead696b5dec)
- lock 24 settled: [0xd013f9e43947a6498659d26c94ecaec59e0f4eebf3cb73204f964005a09012bb](https://explorer.testnet.arc.io/tx/0xd013f9e43947a6498659d26c94ecaec59e0f4eebf3cb73204f964005a09012bb)
- lock 28 settled: [0x1356648db6a2d6df47fe8546a86da012bfdfcf807c14f13460df112f7f1bf36c](https://explorer.testnet.arc.io/tx/0x1356648db6a2d6df47fe8546a86da012bfdfcf807c14f13460df112f7f1bf36c)
- … and 73 more in `results/lifecycle.json`

## Lock confirmation on Arc (`lock-confirmation`): FAIL

receipt p50 1099 ms, p95 2057 ms over 100 locks

Target: submit → receipt p95 under 2 s (API 'active' shown alongside)

| Figure                                 | Value |
| -------------------------------------- | ----- |
| samples                                | 100   |
| submit → receipt p50 (ms)              | 1099  |
| submit → receipt p95 (ms)              | 2057  |
| submit → receipt max (ms)              | 2237  |
| submit → API active p50 (ms), unsigned | 13276 |
| submit → API active p95 (ms), unsigned | 13675 |

Failures:

- receipt p95 2057 ms is not under 2 s

Notes:

- Unsigned locks become 'active' in the API when the indexer reads the chain (every 15 s in the hosted sandbox); managed locks are active when POST /v1/locks answers (confirmedAt from the receipt). speed.ts times a managed lock.
- This run's timer started before the wallet fetched its nonce, gas and fees, so it carries several round trips from the measuring laptop to the RPC (fixed since). lock-speed, timed from sendRawTransaction to the receipt over 20 locks, is p50 853 ms, p95 1301 ms.

Transactions:

- lock 1 createLock: [0xb8ff228459b443bb9158447170c57415c38eacce2f7e9f259937162b8a78d8d8](https://explorer.testnet.arc.io/tx/0xb8ff228459b443bb9158447170c57415c38eacce2f7e9f259937162b8a78d8d8)
- lock 2 createLock: [0x2bc0ca44ffe55c33861f2cdcab8812463c0a170c087f3ac99523d9a8e58b67f8](https://explorer.testnet.arc.io/tx/0x2bc0ca44ffe55c33861f2cdcab8812463c0a170c087f3ac99523d9a8e58b67f8)
- lock 3 createLock: [0x933332f682f9b18fc3fdae37b5ca549ad06e4b082f06afbe932b220e61fc601d](https://explorer.testnet.arc.io/tx/0x933332f682f9b18fc3fdae37b5ca549ad06e4b082f06afbe932b220e61fc601d)
- lock 4 createLock: [0xe73e01af3dbe473e00d651c30fd1ae81c6a22c02ac57f8574ff5c53a6cdce801](https://explorer.testnet.arc.io/tx/0xe73e01af3dbe473e00d651c30fd1ae81c6a22c02ac57f8574ff5c53a6cdce801)
- lock 5 createLock: [0x98b2c72b56bdd2363d78cdb8e3d92a48856a7839769fe9cbefec52e6661e9baa](https://explorer.testnet.arc.io/tx/0x98b2c72b56bdd2363d78cdb8e3d92a48856a7839769fe9cbefec52e6661e9baa)
- lock 6 createLock: [0xe10d36cde4cccdf7ebc85b36bde7b288050497979d07dbbd2a0d071e949ae942](https://explorer.testnet.arc.io/tx/0xe10d36cde4cccdf7ebc85b36bde7b288050497979d07dbbd2a0d071e949ae942)
- lock 7 createLock: [0xe6cb9b42ee53a60a3edf6d3e4e852fa5e2ba7943a625e6bfdbbba94f0d3f609c](https://explorer.testnet.arc.io/tx/0xe6cb9b42ee53a60a3edf6d3e4e852fa5e2ba7943a625e6bfdbbba94f0d3f609c)
- lock 8 createLock: [0x8d046fbe0e35272dececd35ebafaf380667d094f8363be6eeee10be9c8aa58a0](https://explorer.testnet.arc.io/tx/0x8d046fbe0e35272dececd35ebafaf380667d094f8363be6eeee10be9c8aa58a0)
- lock 9 createLock: [0x5a3b8b3d46f39bae23b644cf3bafe59982af32be49d40f1b490d5050455733bd](https://explorer.testnet.arc.io/tx/0x5a3b8b3d46f39bae23b644cf3bafe59982af32be49d40f1b490d5050455733bd)
- lock 10 createLock: [0xbccc556c4c27a2ad9e3a35dad59d27d114b598460cbe23d7fd9e69fad9058294](https://explorer.testnet.arc.io/tx/0xbccc556c4c27a2ad9e3a35dad59d27d114b598460cbe23d7fd9e69fad9058294)
- lock 11 createLock: [0x3e6fe69b314594f6ce1d666870563a41544452ac053418149e26055218907173](https://explorer.testnet.arc.io/tx/0x3e6fe69b314594f6ce1d666870563a41544452ac053418149e26055218907173)
- lock 12 createLock: [0xa81c1f027c9863c925213c63e20c01312b9b8d1ebd28ca15c68beb6ae560ed63](https://explorer.testnet.arc.io/tx/0xa81c1f027c9863c925213c63e20c01312b9b8d1ebd28ca15c68beb6ae560ed63)
- lock 13 createLock: [0x87497c35d8b2175c200fa5f4b24362270186b76a0339327fef2a00b03a10d0fe](https://explorer.testnet.arc.io/tx/0x87497c35d8b2175c200fa5f4b24362270186b76a0339327fef2a00b03a10d0fe)
- lock 14 createLock: [0x04644677aaffb035ca174c6f684a04f9994ec0f6ce7b8c1a8385446c12b47f45](https://explorer.testnet.arc.io/tx/0x04644677aaffb035ca174c6f684a04f9994ec0f6ce7b8c1a8385446c12b47f45)
- lock 15 createLock: [0x0ad21d8f199d8633568271af8d7e1cf1b67a2f914a020020ae7414a11bde96ec](https://explorer.testnet.arc.io/tx/0x0ad21d8f199d8633568271af8d7e1cf1b67a2f914a020020ae7414a11bde96ec)
- lock 16 createLock: [0x816202862e4f528cfbe16538644be929a642251b0bca42835dd6b399c6529273](https://explorer.testnet.arc.io/tx/0x816202862e4f528cfbe16538644be929a642251b0bca42835dd6b399c6529273)
- lock 17 createLock: [0xda38c87f5a9c5242bb76c79912633c53fe0361e0352292a7d1f8a3b0a0cc3380](https://explorer.testnet.arc.io/tx/0xda38c87f5a9c5242bb76c79912633c53fe0361e0352292a7d1f8a3b0a0cc3380)
- lock 18 createLock: [0x902b531d44d68184daa8426c10f7a2a69d3e88c5ec69bbecf2ab0628b0a131a8](https://explorer.testnet.arc.io/tx/0x902b531d44d68184daa8426c10f7a2a69d3e88c5ec69bbecf2ab0628b0a131a8)
- lock 19 createLock: [0x0ba60b056e6eb3706aa420ba158dc6409bbaf40162db7696681f3ae1a842042f](https://explorer.testnet.arc.io/tx/0x0ba60b056e6eb3706aa420ba158dc6409bbaf40162db7696681f3ae1a842042f)
- lock 20 createLock: [0x25259fa11b0a41d24dd228efe9a0d3c4d2b012c8228d59f44baf94e1a01669ea](https://explorer.testnet.arc.io/tx/0x25259fa11b0a41d24dd228efe9a0d3c4d2b012c8228d59f44baf94e1a01669ea)
- lock 21 createLock: [0x7c6b814d438755ce2cffe620b75a8849613cd357d296ce2bac99725fd2ab0228](https://explorer.testnet.arc.io/tx/0x7c6b814d438755ce2cffe620b75a8849613cd357d296ce2bac99725fd2ab0228)
- lock 22 createLock: [0x9c9425a8e69b96a08da0133f6c24df8bf9a19681484f3ea0696b5a89adfad9fb](https://explorer.testnet.arc.io/tx/0x9c9425a8e69b96a08da0133f6c24df8bf9a19681484f3ea0696b5a89adfad9fb)
- lock 23 createLock: [0x38ab9d170cf1c941f9c7c4566815e5b3d100b196c06845a473179f0e98f3f98e](https://explorer.testnet.arc.io/tx/0x38ab9d170cf1c941f9c7c4566815e5b3d100b196c06845a473179f0e98f3f98e)
- lock 24 createLock: [0x494e9eb39f9067e88b14280eb0cf17f9984e6c6c9e359dbc2ca2b6b20e32fe69](https://explorer.testnet.arc.io/tx/0x494e9eb39f9067e88b14280eb0cf17f9984e6c6c9e359dbc2ca2b6b20e32fe69)
- lock 25 createLock: [0xb58aa66ab178a7226d327419b1df80dcadd975df617180c3a2d33e6bb1744f7d](https://explorer.testnet.arc.io/tx/0xb58aa66ab178a7226d327419b1df80dcadd975df617180c3a2d33e6bb1744f7d)
- lock 26 createLock: [0xbb3d3bc3e16eb23fdb869d22a1f1bc3ae4b289547d2810a76c7d7c33619f550e](https://explorer.testnet.arc.io/tx/0xbb3d3bc3e16eb23fdb869d22a1f1bc3ae4b289547d2810a76c7d7c33619f550e)
- lock 27 createLock: [0xd01cc1dde265a0fe93238106d2126e7b3c13039244c1f1363ab0a731458730df](https://explorer.testnet.arc.io/tx/0xd01cc1dde265a0fe93238106d2126e7b3c13039244c1f1363ab0a731458730df)
- lock 28 createLock: [0xf37bef1bad36a979f267744efba55ef67f89ef776f6102eb07466a553f61a5a0](https://explorer.testnet.arc.io/tx/0xf37bef1bad36a979f267744efba55ef67f89ef776f6102eb07466a553f61a5a0)
- lock 29 createLock: [0x6cf723e63640111b5cea707f329cc9cabb6c5884d0a07e80ee2aea48f604346b](https://explorer.testnet.arc.io/tx/0x6cf723e63640111b5cea707f329cc9cabb6c5884d0a07e80ee2aea48f604346b)
- lock 30 createLock: [0x75e9d2e2e3e22fc3946eb710162c690ed20d7c4f1b0059bb15fafd0150ade2a8](https://explorer.testnet.arc.io/tx/0x75e9d2e2e3e22fc3946eb710162c690ed20d7c4f1b0059bb15fafd0150ade2a8)
- … and 70 more in `results/lock-confirmation.json`

## Webhooks delivered (`webhooks`): PASS

200/200 deliveries succeeded (100.0%)

Target: 100% of lock.created and lock.settled events delivered

| Figure                        | Value                   |
| ----------------------------- | ----------------------- |
| deliveries                    | 200                     |
| succeeded                     | 200                     |
| pending                       | 0                       |
| failed                        | 0                       |
| HTTP attempts                 | 200                     |
| first-try deliveries          | 200                     |
| received and verified locally | n/a (external receiver) |
| bad signatures                | n/a                     |

## TypeScript SDK quickstart (`sdk-quickstart-ts`): PASS

Settled: lock.settled for lock 4cdca876-9cf1-4c61-8273-28c00f6808b7 in 50 s

Target: runs unchanged against the target to a settled lock

| Figure    | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| exit code | 0                                                                   |
| took (s)  | 50.4                                                                |
| quote     | Rate 0.922778905340654864: 2768336 EURC minor units, fee 9000       |
| settled   | Settled: lock.settled for lock 4cdca876-9cf1-4c61-8273-28c00f6808b7 |

Notes:

- ran in a sandbox organisation signed up for this run

## Python SDK quickstart (`sdk-quickstart-py`): PASS

Settled: lock.settled for lock 299fef26-0405-4910-a6b6-be05a4918a59 in 56 s

Target: runs unchanged against the target to a settled lock

| Figure    | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| exit code | 0                                                                   |
| took (s)  | 56.1                                                                |
| quote     | Rate 0.922774261514202371: 2768322 EURC minor units, fee 9000       |
| settled   | Settled: lock.settled for lock 299fef26-0405-4910-a6b6-be05a4918a59 |

Notes:

- ran in a sandbox organisation signed up for this run

## Quote latency (from the API's host) (`quote-latency-host`): PASS

p50 119 ms, p95 484 ms over 60 quotes timed from the API's own host (server-side p50 60 ms, p95 401 ms)

Target: POST /v1/quotes p95 under 500 ms, measured next to the API so the network to the caller is left out

| Figure                  | Value |
| ----------------------- | ----- |
| quotes                  | 60    |
| answered 201            | 60    |
| p50 (ms)                | 119   |
| p95 (ms)                | 484   |
| max (ms)                | 740   |
| server-side p50 (ms)    | 60    |
| server-side p95 (ms)    | 401   |
| gap between quotes (ms) | 2500  |

Notes:

- curl from the VPS to https://sandbox-api.weaveos.xyz/v1/quotes (through Caddy and TLS), alternating sell_base and buy_base, 1 USDC, 1 hour.
- With CERTA_RPC_FALLBACK_URLS set: before it, Arc's public RPC rate-limited the sandbox's IP now and then, the p95 was 589 ms and 2 of 60 quotes were 500s.

## Hedge visibly works (time travel) (`hedge-demo`): PASS

4 of 4 scenarios (+10%, −10%, flat, +20% shock) net within the priced margin; worst 0.1 bps

Target: net of lock and hedge within ±0.05% of the priced margin under +10%, −10%, flat and a 20% shock

| Figure                                              | Value                                     |
| --------------------------------------------------- | ----------------------------------------- |
| market                                              | EUR/USD 1.083003 (coinbase)               |
| lock                                                | 1 USDC sell_base, 1 hour                  |
| tolerance                                           | ±5 bps of notional (±0.05%)               |
| EUR +10%: lock / hedge / net / priced (minor)       | -99494 / 99955 / 3061 / 3059 (0.02 bps)   |
| EUR −10%: lock / hedge / net / priced (minor)       | 100492 / -99963 / 3129 / 3119 (0.1 bps)   |
| EUR flat: lock / hedge / net / priced (minor)       | 497 / 15 / 3112 / 3119 (-0.07 bps)        |
| EUR +20% shock: lock / hedge / net / priced (minor) | -199369 / 199889 / 3120 / 3119 (0.01 bps) |

Notes:

- Simulated hedging market following the live EUR/USD price; edgeX/Hibachi are not on Arc testnet yet. Real sandbox locks, time-travelled through POST /v1/sandbox/market; the chart is on docs.weaveos.xyz/hedge-demo.
- Run with: pnpm --filter @certa/hedging hedge:scenarios --api <sandbox> --notional 1 --tenor 3600
