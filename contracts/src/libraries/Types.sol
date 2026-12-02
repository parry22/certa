// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice Which way the customer trades. Pairs are base/quote with USDC as base in v1.
/// SELL_BASE: customer delivers base (USDC) at maturity, receives quote (EURC).
/// BUY_BASE:  customer delivers quote (EURC) at maturity, receives base (USDC).
enum Side {
    SELL_BASE,
    BUY_BASE
}

enum LockStatus {
    None,
    Active,
    Settled,
    Cancelled,
    Defaulted
}

/// @notice A signed, time-limited price for a lock (EIP-712 typed data).
/// @dev All amounts are token minor units (6 decimals for USDC and EURC on Arc's ERC-20
///      interface). `rate` is quote-token per base-token with 18 decimals.
///      `partnerMarkup` (v1.1) is a USDC amount a partner platform adds for one of its
///      members, on top of `fee`. It is paid upfront, in full, to the partner named by
///      `partnerId`; the rate, deposit and settlement amounts do not include it.
struct Quote {
    address customer;
    address receiver;
    bytes32 pairId;
    Side side;
    uint256 deliverAmount;
    uint256 receiveAmount;
    uint256 rate;
    uint256 fee;
    uint256 partnerMarkup;
    uint256 deposit;
    uint64 maturity;
    uint64 expiry;
    uint256 nonce;
    bytes32 partnerId;
}

/// @notice A signed price for cancelling an active lock early.
struct CancelQuote {
    uint256 lockId;
    uint256 cost;
    uint64 expiry;
    uint256 nonce;
}

struct Lock {
    address customer;
    address receiver;
    bytes32 pairId;
    Side side;
    LockStatus status;
    uint64 createdAt;
    uint64 maturity;
    address deliverToken;
    address receiveToken;
    uint256 deliverAmount;
    uint256 receiveAmount;
    uint256 rate;
    /// @notice The USDC leg of the lock; every risk limit is measured in it.
    uint256 usdcNotional;
    uint256 deposit;
    uint256 reserve;
    bytes32 partnerId;
}
