// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice The subset of Chainlink's AggregatorV3Interface that OracleAdapter reads.
///         Any source (Chainlink, a Pyth/RedStone wrapper, PushedPriceFeed) can sit behind it.
interface IAggregatorV3 {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        );
}
