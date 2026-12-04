// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice A Pyth price: `price × 10^expo`, with a confidence interval of the same scale.
struct PythPrice {
    int64 price;
    uint64 conf;
    int32 expo;
    uint256 publishTime;
}

/// @notice The subset of Pyth's on-chain contract (IPyth) that Certa reads or calls.
/// @dev Pyth is a pull oracle: a price is only on-chain after someone posts a signed update
///      from Pyth's Hermes service with `updatePriceFeeds` (paying `getUpdateFee`). The
///      `Unsafe` getters return the last posted price whatever its age; callers check the age.
interface IPyth {
    function getPriceUnsafe(bytes32 id) external view returns (PythPrice memory);

    function getEmaPriceUnsafe(bytes32 id) external view returns (PythPrice memory);

    function getUpdateFee(bytes[] calldata updateData) external view returns (uint256);

    function updatePriceFeeds(bytes[] calldata updateData) external payable;
}
