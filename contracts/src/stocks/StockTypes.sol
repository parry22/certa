// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice What a Stock Lock is for. All three share one payoff (see StockLockManager):
///         Forward      lock one price (lowerStrike == upperStrike).
///         EarningsLock a forward or collar whose maturity falls after a known event
///                      (an earnings release at `eventTime`), priced for the event.
///         Collar       a zero-cost collar: the price is locked inside a band
///                      [lowerStrike, upperStrike] instead of at one point.
enum Product {
    Forward,
    EarningsLock,
    Collar
}

/// @notice Long: the holder gains when the stock rises (locks a buying price).
///         Short: the holder gains when it falls (locks a selling price).
enum Direction {
    Long,
    Short
}

enum StockLockStatus {
    None,
    Active,
    Settled,
    Defaulted
}

/// @notice A signed, time-limited price for a Stock Lock (EIP-712 typed data).
/// @dev `quantity` is in B20 token units (8 decimals). Strikes are USD NAV per whole B20
///      token with 18 decimals (the NAV includes the corporate-action multiplier). Every
///      USDC amount has 6 decimals.
struct StockQuote {
    address customer;
    bytes32 stockId;
    Product product;
    Direction direction;
    uint256 quantity;
    uint256 lowerStrike;
    uint256 upperStrike;
    uint256 deposit;
    uint256 fee;
    uint256 partnerMarkup;
    bytes32 partnerId;
    uint64 eventTime;
    uint64 maturity;
    uint64 expiry;
    uint256 nonce;
}

struct StockLock {
    /// @notice Who created the lock; exposure is recorded against them. The NFT holder,
    ///         not the creator, receives the settlement and the deposit.
    address creator;
    bytes32 stockId;
    Product product;
    Direction direction;
    StockLockStatus status;
    uint64 createdAt;
    uint64 eventTime;
    uint64 maturity;
    uint64 grace;
    uint256 quantity;
    uint256 lowerStrike;
    uint256 upperStrike;
    /// @notice The token's corporate-action multiplier when the lock was created.
    uint256 multiplierAtLock;
    /// @notice quantity × NAV at creation, in USDC; every risk limit is measured in it.
    uint256 usdcNotional;
    uint256 deposit;
    uint256 reserve;
    bytes32 partnerId;
}

/// @notice How a lock settled.
struct StockSettlement {
    uint256 nav;
    uint256 multiplier;
    uint64 navUpdatedAt;
    /// @notice USDC the holder gained (positive) or owed (negative).
    int256 pnl;
}
