# Certa contracts: admin powers and assumptions

Written for the smart contract audit (Phase 11). Covers every contract in `contracts/src` as
of v1.1 (2026-12-02: partner markup, intraday and weekend locks). Every power below is
enforced on-chain by OpenZeppelin `AccessControl`.

## Roles

| Role                         | Held by (testnet)       | Held by (mainnet, planned)    | Purpose                                                                             |
| ---------------------------- | ----------------------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| `DEFAULT_ADMIN_ROLE` (ADMIN) | Deployer EOA            | Safe multisig                 | Grants and revokes every role; sets parameters, limits, pairs and oracles; unpauses |
| `PRICER`                     | Deployer EOA            | Pricing engine key in HSM/MPC | Signs quotes and cancel quotes off-chain (EIP-712). Never sends transactions        |
| `KEEPER`                     | Deployer EOA            | Settlement keeper service     | Settles on a customer's behalf; declares defaults                                   |
| `RISK`                       | Deployer EOA            | Risk monitor service          | Pauses new locks (globally or per pair)                                             |
| `PAUSER`                     | Deployer EOA            | On-call and risk monitor      | Pauses new locks only                                                               |
| `COMPLIANCE`                 | Deployer EOA            | Backend compliance service    | Maintains the KYB allowlist                                                         |
| `TREASURY`                   | Deployer EOA            | Treasury multisig             | Withdraws surplus settlement float                                                  |
| `FEEDER` (PushedPriceFeed)   | Deployer EOA            | Keeper relaying StableFX      | Pushes prices into a PushedPriceFeed                                                |
| `OPERATOR`                   | LockManager, Settlement | Same                          | Contract-to-contract calls only; never an EOA                                       |

`OPERATOR` wiring: LockManager holds it on CertaPool, RiskManager, CollateralEscrow and
FeeRouter. Settlement holds it on CollateralEscrow and LockManager.

## Admin powers, by contract

### LockManager

| Function            | Role                  | Power                                                                            | Bound on-chain                                                                                                                               |
| ------------------- | --------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `setParams`         | ADMIN                 | Min/max tenor, deposit band, reserve %, max fee, oracle band, max partner markup | minTenor > 0; deposit ≤ 100%; reserve 0 < r ≤ 100%; max fee ≤ 10%; oracle band ≤ 20%; max markup (`maxMarkupBps`) ≤ 5% (500 bps, hard-coded) |
| `setPair`           | ADMIN                 | Enable/disable a pair, set its quote token                                       | Base is always USDC; quote ≠ USDC, ≠ 0                                                                                                       |
| `setKyb`            | COMPLIANCE            | Allow or remove an address from creating locks                                   | None. Removing an address does not affect its existing locks                                                                                 |
| `grantRole(PRICER)` | ADMIN                 | Who can sign quotes                                                              | None. **A compromised PRICER key can sign any quote that passes the bounds below**                                                           |
| `close`             | OPERATOR (Settlement) | Close an active lock as Settled or Defaulted                                     | Only from Active; only those two statuses                                                                                                    |

What limits a compromised PRICER key on a new lock: KYB allowlist (the caller must be the
KYB-approved customer); the deposit band, fee cap, markup cap and oracle band as configured
by ADMIN (deployed: deposit 5–10%, fee ≤ 1%, partner markup ≤ 5%, rate within 3% of the
oracle mid; ADMIN can widen them to the hard bounds in the table above: fee ≤ 10%, band
≤ 20%, deposit up to 100%; the markup cap cannot go above 5%); a markup is paid only to a
partner that ADMIN has made active in FeeRouter; amounts must match the signed rate to
within 1 minor unit; a reserve of at least 1 minor unit; all RiskManager limits. On a
cancel, the PRICER sets `cost` freely: a malicious cancel quote can only charge the
customer who chooses to submit it.

#### Partner markup (v1.1)

A partner platform may add a markup to a quote it requests for one of its members. The
pricing engine signs it into the quote as `partnerMarkup`, a USDC amount (minor units).

- **Bounds, checked in `createLock`:** `partnerMarkup ≤ usdcNotional × maxMarkupBps / 10,000`,
  else `MarkupTooHigh(markup, max)`. `maxMarkupBps` is a `Params` field (deployed 500 = 5%;
  `setParams` rejects anything above 500; 0 disables markups). A non-zero markup needs a
  non-zero `partnerId` that is active in FeeRouter (`isActivePartner`), else
  `MarkupWithoutPartner()`.
- **Flow:** in the same transaction as the lock, LockManager pulls `fee + partnerMarkup` from
  the customer into FeeRouter (plus the deposit into escrow, as before) and calls
  `distribute(lockId, fee, partnerId, partnerMarkup)`. The fee split is unchanged. The whole
  markup goes to the partner's payout address through the pull-payment path: if the transfer
  fails (for example, a blocked address) it is owed to that address in FeeRouter, claimable
  by it only. FeeRouter emits `MarkupPaid(lockId, partnerId, payout, amount)`.
- **What it does not change:** the locked rate, the deposit, the reserve, risk exposure and
  the settlement amounts. The markup is paid once, at creation, and never refunded on
  cancel or default (like the fee). It is not stored in the `Lock` struct.
- **Customer approval:** customers approve LockManager for `deposit + fee + partnerMarkup`.

#### Quote struct and EIP-712 typehash (v1.1)

`partnerMarkup` sits directly after `fee`. The signed type string is:

```
Quote(address customer,address receiver,bytes32 pairId,uint8 side,uint256 deliverAmount,uint256 receiveAmount,uint256 rate,uint256 fee,uint256 partnerMarkup,uint256 deposit,uint64 maturity,uint64 expiry,uint256 nonce,bytes32 partnerId)
```

`hashQuote` encodes the struct in two halves to stay under the stack limit; a fuzz test
proves it equals the canonical `keccak256(abi.encode(QUOTE_TYPEHASH, q))` struct hash under
the `Certa LockManager` / version `1` domain. Quotes signed under the v1 typehash do not
verify against a v1.1 LockManager (and vice versa).

`LockCreated` gains a flat `uint256 partnerMarkup` argument between `fee` and `quoteNonce`:
`LockCreated(uint256 indexed lockId, address indexed customer, bytes32 indexed pairId, Lock lock, uint256 fee, uint256 partnerMarkup, uint256 quoteNonce)`.
The `Lock` tuple is unchanged.

#### Tenors (v1.1)

`minTenor` is a `Params` field, so intraday and weekend locks need no code change. Testnet
and local deploy with 10 minutes (`MIN_TENOR`); mainnet will use 1 hour (decision 2026-12-02,
replacing the earlier 7-day mainnet minimum). Nothing else assumes a tenor of a day or more:
the 48-hour default grace runs from maturity whatever the tenor, Settlement never reads the
oracle, and the oracle's staleness check applies only when a lock is created. Unit tests
cover 1-hour and 72-hour locks through settle, cancel and default.

### Settlement

| Function         | Role               | Power                         | Bound                                                                                                                            |
| ---------------- | ------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `settle`         | Customer or KEEPER | Settle a matured lock         | Takes exactly `deliverAmount`; pays exactly `receiveAmount`, now or (float short) as an amount owed to the receiver              |
| `settleDefault`  | KEEPER             | Seize the deposit to the pool | Only after maturity + the lock's grace; never once the customer has settled                                                      |
| `withdrawFloat`  | TREASURY           | Withdraw any float not owed   | **Can withdraw float needed for upcoming maturities.** Those payouts then become owed (not reverted) until the float is refilled |
| `setGracePeriod` | ADMIN              | Default grace                 | 0 < grace ≤ 30 days. Lowering it never shortens an existing lock's grace; raising it applies to existing locks                   |

### CertaPool

| Function                     | Role     | Power                                      | Bound                                                                       |
| ---------------------------- | -------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| `reserve` / `releaseReserve` | OPERATOR | Earmark capital per lock                   | Reserve ≤ total assets; one reserve per lock                                |
| `setWithdrawalNotice`        | ADMIN    | Withdrawal notice                          | ≤ 90 days. Applies to new requests only                                     |
| `setRiskManager`             | ADMIN    | Where claims read the utilisation cap from | Unset: claims are limited only by free assets. Wrong address: claims revert |

The pool has no function that lets any role take investor assets. Assets leave only through
`claim` (to the requester's chosen receiver, after notice, never above the utilisation cap,
at the lower of the value at request and at claim). `collectDeferred` can only move USDC
into the pool.

### CollateralEscrow

| Function                    | Role     | Power                                                                                                       |
| --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `recordDeposit` / `release` | OPERATOR | Record and pay out a lock's deposit, never more than recorded. Seizing a deposit is a `release` to the pool |

### RiskManager

| Function                  | Role           | Power            | Bound                                                                    |
| ------------------------- | -------------- | ---------------- | ------------------------------------------------------------------------ |
| `setLimits`               | ADMIN          | All four limits  | Non-zero; per-customer ≥ per-lock; utilisation ≤ 100%; amounts ≤ uint128 |
| `pause` / `pausePair`     | PAUSER or RISK | Stop new locks   | Never affects settlement, cancellation or defaults                       |
| `unpause` / `unpausePair` | ADMIN          | Resume new locks | Two-person rule is the multisig's threshold                              |

### OracleAdapter and PushedPriceFeed

| Function        | Role   | Power                                                                    |
| --------------- | ------ | ------------------------------------------------------------------------ |
| `setPairOracle` | ADMIN  | Choose the two sources, inversion, staleness and max disagreement (≤ 5%) |
| `push`          | FEEDER | Set a pushed price (must be positive)                                    |

### FeeRouter

| Function          | Role                   | Power                                                   | Bound                                                                                                                       |
| ----------------- | ---------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `setPoolShare`    | ADMIN                  | Pool vs protocol split                                  | ≤ 100%                                                                                                                      |
| `setTreasury`     | ADMIN                  | Protocol fee recipient                                  | ≠ 0                                                                                                                         |
| `setPartner`      | ADMIN                  | Partner payout, revenue share, and whether it is active | ≤ 100% of the protocol part; payout ≠ 0 when active. Deactivating a partner stops new markup quotes for it at `createLock`  |
| `distribute`      | OPERATOR (LockManager) | Split a funded fee; pay a funded markup to the partner  | `fee + markup` must be held and not owed; a non-zero markup needs an active partner (`InactivePartner`), checked again here |
| `isActivePartner` | View                   | Whether a partner can receive a markup now              | Used by LockManager when it checks a quote                                                                                  |

FeeRouter never keeps USDC: every fee and markup is paid out in the same call, and the only
USDC it holds is what it owes to recipients whose transfer failed (an invariant test checks
`balance == totalClaimable`).

## Not upgradeable

No proxies, no `selfdestruct`, no `delegatecall`. A bug is handled by pausing new locks,
letting existing locks settle (or cancel), deploying a fixed set and migrating. ADMIN cannot
change contract code.

## Assumptions

1. **Tokens.** USDC and EURC are 6-decimal ERC-20s at their Arc addresses. They may block
   addresses (transfers to or from a blocked address revert). They have no transfer fees and
   no rebasing. USDC's 18-decimal native-balance view is never used.
2. **Every lock has a USDC leg.** Pairs are USDC/X. Risk limits are measured in that leg.
3. **Rate convention.** `rate` = quote-token per base-token, 18 decimals. SELL_BASE: customer
   delivers USDC and receives EURC. BUY_BASE: the reverse.
4. **The pricing engine is trusted within the bounds listed above.** The oracle band (3% as
   deployed) is a sanity check against a compromised key, not a pricing input.
5. **The float is funded off-chain.** The treasury buys EURC (via Circle StableFX) before
   maturities. The hedge on an FX venue covers the rate move. The contracts guarantee the
   exact payout, paid at settlement or owed to the receiver until the float is refilled; they
   do not guarantee the float is full. A customer who delivers can never be defaulted.
6. **The pool is the economic counterparty for losses on-chain.** Cancellation costs and
   seized deposits go to the pool. Hedge P&L and venue margin are off-chain (Phase 3).
7. **Early cancellation cost is never negative.** A customer exiting early at a favourable
   rate gets at most their deposit back.
8. **Fees and partner markups are paid up front and not refunded** on cancel or default.
9. **Late settlement is allowed** until a keeper declares a default, after maturity plus the
   lock's grace. A defaulted lock cannot be settled.
10. **Deferred payments.** If a payout or refund transfer fails (for example, a blocked
    address), the amount becomes claimable by that same address only. It is not redirectable,
    so a blocked address cannot use Certa to route funds elsewhere.
11. **Time.** Maturity, quote expiry, oracle staleness and withdrawal notice use
    `block.timestamp`. Arc's deterministic finality and these durations (seconds to months;
    the shortest lock is 1 hour on mainnet) make validator timestamp leeway irrelevant.
12. **Oracle sources on testnet are not independent.** Both are PushedPriceFeeds controlled by
    one key. No EUR/USD feed from Chainlink, Pyth (Core) or RedStone was confirmed on Arc
    testnet on 2026-12-01. **An independent on-chain source is required before mainnet.**
13. **Pool share price.** A claim pays the lower of the shares' value at request and at claim:
    queued shares bear losses but earn nothing. A 6-decimal virtual share offset defends the
    first deposit against inflation attacks. Mature requests are not served in order; any can
    claim, up to the utilisation cap.
14. **Arc-specific.** Arc rejects transactions from protocol-blocked sender addresses. Contracts
    never send native value, so the native-USDC rules (no transfers to `address(0)`, 18
    decimals) do not apply.

15. **Deployments are a fixed set.** A new LockManager must come with a new pool and escrow:
    lock IDs restart at 1 and would collide on `reserveOf` and `depositOf`.
16. **Every lock reserves pool capital.** A lock whose reserve would round to zero is rejected.
17. **Partner markups are the partner's business with its member.** Certa bounds the
    markup (≤ 5% of the USDC notional) and pays it to the partner's registered payout
    address; it does not check how the partner discloses it. The markup is in the signed
    quote, so the customer sees it before submitting the lock.

## Known limitations to resolve before mainnet

- Independent EUR/USD oracle on Arc (assumption 12).
- ADMIN to a Safe; roles split across separate keys; PRICER key in HSM or MPC custody.
- Pool depositor eligibility (KYC/KYB allowlist) is not enforced on-chain yet (Phase 8).
- Pilot caps (Phase 11) will be set through `setLimits`. They are on-chain once set.
- The app's Postgres role owns the audit-log table and could disable its append-only trigger.
  Production needs a separate, non-owner role.
