// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAggregatorV3Rounds, IB20OracleRegistry} from "./interfaces/IB20.sol";

/// @title B20NavOracle
/// @notice Reads Chainlink "Base Tokenized Equities (Coinbase B20)" NAV feeds for Certa Stock
///         Locks. A NAV is the total-return value of one whole B20 token in USD: the share
///         price times the token's corporate-action multiplier, so splits and reinvested
///         dividends are already in it. Prices are returned with 18 decimals.
/// @dev Two safety rules from Chainlink's B20 guidance:
///      - never price against a paused oracle (the registry pauses a token during a
///        corporate action);
///      - never use a stale answer. The feeds update 24/5 and freeze outside market hours,
///        so `maxStaleness` must cover a weekend; the pricing engine widens or pauses quotes
///        while the market is closed.
contract B20NavOracle is AccessControl {
    uint256 internal constant WAD = 1e18;

    struct Stock {
        address token;
        IAggregatorV3Rounds feed;
        uint64 maxStaleness;
    }

    IB20OracleRegistry public immutable registry;
    mapping(bytes32 stockId => Stock) public stocks;

    event StockSet(bytes32 indexed stockId, address token, address feed, uint64 maxStaleness);

    error UnknownStock(bytes32 stockId);
    error OraclePaused(bytes32 stockId);
    error StalePrice(uint256 updatedAt, uint256 maxStaleness);
    error InvalidPrice();
    error NotFirstRoundAtMaturity(uint80 roundId);
    error InvalidConfig();

    constructor(address admin, IB20OracleRegistry registry_) {
        if (address(registry_) == address(0)) revert InvalidConfig();
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setStock(bytes32 stockId, address token, IAggregatorV3Rounds feed, uint64 maxStaleness)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (token == address(0) || address(feed) == address(0) || maxStaleness == 0) {
            revert InvalidConfig();
        }
        stocks[stockId] = Stock(token, feed, maxStaleness);
        emit StockSet(stockId, token, address(feed), maxStaleness);
    }

    /// @notice The latest NAV, refused while the oracle is paused or stale.
    /// @return nav NAV per whole token, 18 decimals.
    /// @return updatedAt When the feed last updated.
    /// @return multiplier The token's corporate-action multiplier, 18 decimals.
    function latestNav(bytes32 stockId)
        external
        view
        returns (uint256 nav, uint256 updatedAt, uint256 multiplier)
    {
        Stock memory s = _stock(stockId);
        multiplier = _unpaused(stockId, s);
        (, int256 answer,, uint256 at,) = s.feed.latestRoundData();
        if (at == 0 || block.timestamp - at > s.maxStaleness) {
            revert StalePrice(at, s.maxStaleness);
        }
        return (_scale(s.feed, answer), at, multiplier);
    }

    /// @notice The settlement NAV for a lock maturing at `maturity`: the first feed round
    ///         published at or after maturity. Nobody chooses the price by choosing when to
    ///         settle: `roundId` must be that first round, or settlement is refused.
    /// @dev Chainlink round ids step by one within a phase. If the round before `roundId`
    ///      cannot be read (a phase boundary), the round is accepted only if it updated
    ///      within `maxStaleness` of maturity.
    function settlementNav(bytes32 stockId, uint80 roundId, uint64 maturity)
        external
        view
        returns (uint256 nav, uint256 updatedAt, uint256 multiplier)
    {
        Stock memory s = _stock(stockId);
        multiplier = _unpaused(stockId, s);
        (, int256 answer,, uint256 at,) = s.feed.getRoundData(roundId);
        if (at < maturity) revert NotFirstRoundAtMaturity(roundId);
        bool previousKnown;
        uint256 previousAt;
        if (roundId > 1) {
            try s.feed.getRoundData(roundId - 1) returns (
                uint80, int256, uint256, uint256 prevAt, uint80
            ) {
                previousKnown = prevAt != 0;
                previousAt = prevAt;
            } catch {}
        }
        if (previousKnown ? previousAt >= maturity : at - maturity > s.maxStaleness) {
            revert NotFirstRoundAtMaturity(roundId);
        }
        return (_scale(s.feed, answer), at, multiplier);
    }

    function _stock(bytes32 stockId) internal view returns (Stock memory s) {
        s = stocks[stockId];
        if (s.token == address(0)) revert UnknownStock(stockId);
    }

    function _unpaused(bytes32 stockId, Stock memory s) internal view returns (uint256 m) {
        bool paused;
        (m, paused) = registry.getOracleParams(s.token);
        if (paused) revert OraclePaused(stockId);
    }

    function _scale(IAggregatorV3Rounds feed, int256 answer) internal view returns (uint256) {
        if (answer <= 0) revert InvalidPrice();
        // casting is safe: answer is positive.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (uint256(answer) * WAD) / (10 ** feed.decimals());
    }
}
