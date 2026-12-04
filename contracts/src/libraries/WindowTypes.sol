// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Side} from "./Types.sol";

/// @notice A signed, time-limited price for a window lock (EIP-712 typed data, 2026-12-04).
///         The fields of `Quote` plus `windowStart`: from then until `maturity` the customer
///         may draw down part of the notional at `rate`, any number of times; what remains
///         settles at `maturity` like a regular lock.
/// @dev Same units as `Quote`: token minor units, `rate` quote per base with 18 decimals.
struct WindowQuote {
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
    uint64 windowStart;
    uint64 maturity;
    uint64 expiry;
    uint256 nonce;
    bytes32 partnerId;
}

/// @notice A window lock's window and its terms at creation. The `Lock` that
///         WindowLockManager.getLock returns always holds what is still to settle.
struct Window {
    /// @notice From this time (inclusive) until maturity (exclusive) the customer may draw down.
    uint64 windowStart;
    /// @notice Number of drawdowns so far.
    uint32 drawdowns;
    /// @notice The lock's terms when it was created.
    uint256 usdcNotional;
    uint256 deliverAmount;
    uint256 receiveAmount;
    uint256 deposit;
    uint256 reserve;
    /// @notice USDC notional drawn down so far.
    uint256 drawnUsdc;
}

/// @notice What one drawdown moved, as WindowLockManager.recordDrawdown returns it.
struct Drawdown {
    /// @notice The USDC leg drawn.
    uint256 usdcAmount;
    /// @notice What the customer delivers now (USDC when selling base, else EURC).
    uint256 deliverAmount;
    /// @notice What the receiver is paid now, at the locked rate.
    uint256 receiveAmount;
    /// @notice The part of the deposit returned to the customer.
    uint256 depositReleased;
}
