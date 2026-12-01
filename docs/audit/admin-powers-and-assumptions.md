# Certa contracts: admin powers and assumptions

Written for the smart contract audit (Phase 11). Covers every contract in `contracts/src` as
of Phase 1. Every power below is enforced on-chain by OpenZeppelin `AccessControl`.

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

| Function            | Role                  | Power                                                        | Bound on-chain                                                                       |
| ------------------- | --------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `setParams`         | ADMIN                 | Min/max tenor, deposit band, reserve %, max fee, oracle band | minTenor > 0; deposit ≤ 100%; reserve 0 < r ≤ 100%; max fee ≤ 10%; oracle band ≤ 20% |
| `setPair`           | ADMIN                 | Enable/disable a pair, set its quote token                   | Base is always USDC; quote ≠ USDC, ≠ 0                                               |
| `setKyb`            | COMPLIANCE            | Allow or remove an address from creating locks               | None. Removing an address does not affect its existing locks                         |
| `grantRole(PRICER)` | ADMIN                 | Who can sign quotes                                          | None. **A compromised PRICER key can sign any quote that passes the bounds below**   |
| `close`             | OPERATOR (Settlement) | Close an active lock as Settled or Defaulted                 | Only from Active; only those two statuses                                            |

What limits a compromised PRICER key on a new lock: KYB allowlist (the caller must be the
KYB-approved customer); deposit 5–10%; fee ≤ 1%; amounts must match the signed rate to
within 1 minor unit; rate within 3% of the oracle mid; all RiskManager limits. On a
cancel, the PRICER sets `cost` freely: a malicious cancel quote can only charge the
customer who chooses to submit it.

### Settlement

| Function         | Role               | Power                                             | Bound                                                                                                                               |
| ---------------- | ------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `settle`         | Customer or KEEPER | Settle a matured lock                             | Pays exactly `receiveAmount`; takes exactly `deliverAmount` from the customer                                                       |
| `settleDefault`  | KEEPER             | Seize the deposit to the pool                     | Only after maturity + grace period                                                                                                  |
| `withdrawFloat`  | TREASURY           | Withdraw any float not owed as a deferred payment | **Can withdraw float needed for upcoming maturities.** Settlement then reverts with `InsufficientFloat` until the float is refilled |
| `setGracePeriod` | ADMIN              | Default grace                                     | 0 < grace ≤ 30 days                                                                                                                 |

### CertaPool

| Function                     | Role     | Power                    | Bound                                        |
| ---------------------------- | -------- | ------------------------ | -------------------------------------------- |
| `reserve` / `releaseReserve` | OPERATOR | Earmark capital per lock | Reserve ≤ total assets; one reserve per lock |
| `setWithdrawalNotice`        | ADMIN    | Withdrawal notice        | ≤ 90 days. Applies to new requests only      |

The pool has no function that lets any role take investor assets. Assets leave only through
`claim` (to the requester's chosen receiver, after notice, from free capital).

### CollateralEscrow

| Function                    | Role     | Power                                                         |
| --------------------------- | -------- | ------------------------------------------------------------- |
| `recordDeposit` / `release` | OPERATOR | Record and pay out a lock's deposit, never more than recorded |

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

| Function       | Role  | Power                            | Bound                       |
| -------------- | ----- | -------------------------------- | --------------------------- |
| `setPoolShare` | ADMIN | Pool vs protocol split           | ≤ 100%                      |
| `setTreasury`  | ADMIN | Protocol fee recipient           | ≠ 0                         |
| `setPartner`   | ADMIN | Partner payout and revenue share | ≤ 100% of the protocol part |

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
4. **The pricing engine is trusted within the bounds listed above.** The oracle band (3%) is a
   sanity check against a compromised key, not a pricing input.
5. **The float is funded off-chain.** The treasury buys EURC (via Circle StableFX) before
   maturities. The hedge on an FX venue covers the rate move. The contracts guarantee exact
   payout or a revert; they do not guarantee the float is full.
6. **The pool is the economic counterparty for losses on-chain.** Cancellation costs and
   seized deposits go to the pool. Hedge P&L and venue margin are off-chain (Phase 3).
7. **Early cancellation cost is never negative.** A customer exiting early at a favourable
   rate gets at most their deposit back.
8. **Fees are paid up front and not refunded** on cancel or default.
9. **Late settlement is allowed** until a keeper declares a default. A defaulted lock cannot
   be settled.
10. **Deferred payments.** If a payout or refund transfer fails (for example, a blocked
    address), the amount becomes claimable by that same address only. It is not redirectable,
    so a blocked address cannot use Certa to route funds elsewhere.
11. **Time.** Maturity, quote expiry, oracle staleness and withdrawal notice use
    `block.timestamp`. Arc's deterministic finality and these durations (seconds to months)
    make validator timestamp leeway irrelevant.
12. **Oracle sources on testnet are not independent.** Both are PushedPriceFeeds controlled by
    one key. No EUR/USD feed from Chainlink, Pyth (Core) or RedStone was confirmed on Arc
    testnet on 2026-12-01. **An independent on-chain source is required before mainnet.**
13. **Pool share price.** Queued withdrawal shares keep bearing gains and losses until claimed
    at the claim-time price. A 6-decimal virtual share offset defends the first deposit against
    inflation attacks.
14. **Arc-specific.** Arc rejects transactions from protocol-blocked sender addresses. Contracts
    never send native value, so the native-USDC rules (no transfers to `address(0)`, 18
    decimals) do not apply.

## Known limitations to resolve before mainnet

- Independent EUR/USD oracle on Arc (assumption 12).
- ADMIN to a Safe; roles split across separate keys; PRICER key in HSM or MPC custody.
- Pool depositor eligibility (KYC/KYB allowlist) is not enforced on-chain yet (Phase 8).
- Pilot caps (Phase 11) will be set through `setLimits`. They are on-chain once set.
