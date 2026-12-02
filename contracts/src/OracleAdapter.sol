// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAggregatorV3} from "./interfaces/IAggregatorV3.sol";
import {IOracleAdapter} from "./interfaces/IOracleAdapter.sol";

/// @title OracleAdapter
/// @notice Reads two independent price sources per pair and returns their mid, refusing to
///         answer if either is stale, invalid, or if they disagree by more than a threshold.
/// @dev Prices are normalised to quote-token per base-token with 18 decimals. A source that
///      publishes the inverse (e.g. EUR/USD when the pair is USDC/EURC) sets `invert`.
contract OracleAdapter is IOracleAdapter, AccessControl {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;

    struct Source {
        IAggregatorV3 feed;
        bool invert;
        uint32 maxStaleness;
    }

    struct PairOracle {
        Source primary;
        Source secondary;
        uint16 maxDeviationBps;
    }

    mapping(bytes32 pairId => PairOracle) internal _pairs;

    /// @dev v1.2: carries both full sources (feed, invert, maxStaleness) so an indexer can
    ///      mirror the configuration.
    event PairOracleSet(
        bytes32 indexed pairId, Source primary, Source secondary, uint16 maxDeviationBps
    );

    error PairNotConfigured(bytes32 pairId);
    error StalePrice(address feed, uint256 updatedAt);
    error InvalidPrice(address feed);
    error PricesDisagree(uint256 primary, uint256 secondary);
    error InvalidConfig();

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setPairOracle(
        bytes32 pairId,
        Source calldata primary,
        Source calldata secondary,
        uint16 maxDeviationBps
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (
            address(primary.feed) == address(0) || address(secondary.feed) == address(0)
                || address(primary.feed) == address(secondary.feed) || maxDeviationBps == 0
                || maxDeviationBps > 500 || primary.maxStaleness == 0 || secondary.maxStaleness == 0
        ) revert InvalidConfig();
        _pairs[pairId] = PairOracle(primary, secondary, maxDeviationBps);
        emit PairOracleSet(pairId, primary, secondary, maxDeviationBps);
    }

    function pairOracle(bytes32 pairId) external view returns (PairOracle memory) {
        return _pairs[pairId];
    }

    /// @inheritdoc IOracleAdapter
    function price(bytes32 pairId) external view returns (uint256 mid) {
        PairOracle memory p = _pairs[pairId];
        if (address(p.primary.feed) == address(0)) revert PairNotConfigured(pairId);
        uint256 a = _read(p.primary);
        uint256 b = _read(p.secondary);
        uint256 lo = a < b ? a : b;
        uint256 diff = a > b ? a - b : b - a;
        if (diff * BPS > lo * p.maxDeviationBps) revert PricesDisagree(a, b);
        mid = (a + b) / 2;
    }

    function _read(Source memory s) internal view returns (uint256 rate) {
        (, int256 answer,, uint256 updatedAt,) = s.feed.latestRoundData();
        if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) {
            revert InvalidPrice(address(s.feed));
        }
        if (block.timestamp - updatedAt > s.maxStaleness) {
            revert StalePrice(address(s.feed), updatedAt);
        }
        // casting is safe: answer > 0 was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        rate = (uint256(answer) * WAD) / (10 ** s.feed.decimals());
        if (s.invert) rate = (WAD * WAD) / rate;
        if (rate == 0) revert InvalidPrice(address(s.feed));
    }
}
