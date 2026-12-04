// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice The part of a Coinbase B20 tokenized-equity token (e.g. AAPLc on Base) that Certa
///         reads. `multiplier()` (18 decimals) is the token's corporate-action multiplier:
///         how many underlying shares one whole token tracks, grown by splits and reinvested
///         dividends.
interface IB20Token {
    function multiplier() external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @notice The Base Tokenized Equities oracle registry (Base mainnet
///         0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD). `paused` is set while a corporate
///         action is processed; Chainlink's guidance is never to settle against it then.
interface IB20OracleRegistry {
    function getOracleParams(address token) external view returns (uint256 multiplier, bool paused);
}

/// @notice Chainlink AggregatorV3, with the round lookup that settlement uses.
interface IAggregatorV3Rounds {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);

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

    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80);
}
