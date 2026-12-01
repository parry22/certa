// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAggregatorV3} from "../interfaces/IAggregatorV3.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title PushedPriceFeed
/// @notice A price that an off-chain FEEDER (e.g. the keeper relaying Circle StableFX quotes)
///         pushes on-chain, exposed through the Chainlink AggregatorV3 interface.
/// @dev Trust: whoever holds FEEDER sets the price. OracleAdapter's cross-check against a
///      second, independent source is what limits that trust.
contract PushedPriceFeed is IAggregatorV3, AccessControl {
    uint8 public immutable override decimals;
    string public description;

    uint80 internal _roundId;
    int256 internal _answer;
    uint256 internal _updatedAt;

    event PricePushed(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    error NonPositivePrice();

    constructor(address admin, uint8 decimals_, string memory description_) {
        decimals = decimals_;
        description = description_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function push(int256 answer) external onlyRole(Roles.FEEDER) {
        if (answer <= 0) revert NonPositivePrice();
        _roundId += 1;
        _answer = answer;
        _updatedAt = block.timestamp;
        emit PricePushed(_roundId, answer, block.timestamp);
    }

    function latestRoundData()
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }
}
