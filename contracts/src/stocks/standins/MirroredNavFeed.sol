// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Roles} from "../../libraries/Roles.sol";
import {IAggregatorV3Rounds} from "../interfaces/IB20.sol";
import {TestnetOnly} from "./Testnet.sol";

/// @title MirroredNavFeed
/// @notice Base Sepolia stand-in for a Chainlink "Base Tokenized Equities" NAV feed (e.g.
///         "Coinbase AAPL", 8 decimals, total-return NAV per token). The FEEDER mirrors the
///         Base mainnet feed: each push copies its answer and its `updatedAt`, so this feed
///         is as fresh, and as frozen outside market hours, as the real one.
/// @dev Same interface as the mainnet aggregator: decimals, description, version,
///      latestRoundData, getRoundData. Round ids count up from 1.
contract MirroredNavFeed is IAggregatorV3Rounds, AccessControl, TestnetOnly {
    struct Round {
        int256 answer;
        uint64 updatedAt;
    }

    uint8 public constant override decimals = 8;
    uint256 public constant version = 1;
    string public override description;
    /// @notice The Base mainnet feed this one mirrors.
    address public immutable mainnetFeed;

    uint80 public latestRound;
    mapping(uint80 roundId => Round) internal _rounds;

    event AnswerMirrored(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    error NonPositiveAnswer();
    error UpdatedAtOutOfOrder(uint256 updatedAt, uint256 latest);
    error UpdatedAtInFuture(uint256 updatedAt);
    error NoDataPresent();

    constructor(address admin, string memory description_, address mainnetFeed_) {
        description = description_;
        mainnetFeed = mainnetFeed_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Record the mainnet feed's answer and its `updatedAt`. The time must not go
    ///         back and must not be in the future.
    function mirror(int256 answer, uint64 updatedAt) external onlyRole(Roles.FEEDER) {
        if (answer <= 0) revert NonPositiveAnswer();
        if (updatedAt > block.timestamp) revert UpdatedAtInFuture(updatedAt);
        uint64 last = _rounds[latestRound].updatedAt;
        if (updatedAt < last) revert UpdatedAtOutOfOrder(updatedAt, last);
        uint80 id = latestRound + 1;
        latestRound = id;
        _rounds[id] = Round(answer, updatedAt);
        emit AnswerMirrored(id, answer, updatedAt);
    }

    function latestRoundData()
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        uint80 id = latestRound;
        if (id == 0) revert NoDataPresent();
        Round memory r = _rounds[id];
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }

    function getRoundData(uint80 roundId)
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        Round memory r = _rounds[roundId];
        if (r.updatedAt == 0) revert NoDataPresent();
        return (roundId, r.answer, r.updatedAt, r.updatedAt, roundId);
    }
}
