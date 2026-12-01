// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface IOracleAdapter {
    /// @return mid quote-token per base-token, 18 decimals.
    function price(bytes32 pairId) external view returns (uint256 mid);
}
