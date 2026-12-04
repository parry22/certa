// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Roles} from "../../libraries/Roles.sol";
import {IB20Token} from "../interfaces/IB20.sol";
import {TestnetOnly} from "./Testnet.sol";

/// @title StandInB20Token
/// @notice Base Sepolia stand-in for a Coinbase B20 tokenized-equity token (e.g. AAPLc): the
///         same 8 decimals and `multiplier()`, mirrored from the Base mainnet token by the
///         FEEDER. It has no supply and nothing can mint it: Certa Stock Locks settle in
///         USDC, so the stand-in exists only to carry the multiplier and to key the registry.
///         It carries no shareholder rights and no claim on any real share.
contract StandInB20Token is IB20Token, ERC20, AccessControl, TestnetOnly {
    uint256 public override multiplier;
    /// @notice The Base mainnet B20 token this stand-in mirrors.
    address public immutable mainnetToken;

    event MultiplierSet(uint256 multiplier);

    error InvalidMultiplier();

    constructor(
        address admin,
        string memory name_,
        string memory symbol_,
        address mainnetToken_,
        uint256 multiplier_
    ) ERC20(name_, symbol_) {
        mainnetToken = mainnetToken_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setMultiplier(multiplier_);
    }

    function decimals() public pure override(ERC20, IB20Token) returns (uint8) {
        return 8;
    }

    /// @notice Mirror the mainnet token's multiplier after a corporate action.
    function setMultiplier(uint256 multiplier_) external onlyRole(Roles.FEEDER) {
        _setMultiplier(multiplier_);
    }

    function _setMultiplier(uint256 m) internal {
        if (m == 0) revert InvalidMultiplier();
        multiplier = m;
        emit MultiplierSet(m);
    }
}
