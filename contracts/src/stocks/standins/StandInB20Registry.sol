// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IB20OracleRegistry, IB20Token} from "../interfaces/IB20.sol";
import {TestnetOnly} from "./Testnet.sol";

/// @title StandInB20Registry
/// @notice Base Sepolia stand-in for the Base Tokenized Equities oracle registry: the same
///         `getOracleParams(token) -> (multiplier, paused)` and `setOraclePaused` as the
///         mainnet registry, with the multiplier read from the (stand-in) token.
contract StandInB20Registry is IB20OracleRegistry, AccessControl, TestnetOnly {
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    mapping(address token => bool) public oraclePaused;

    event OraclePausedSet(address indexed token, bool paused);

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    function getOracleParams(address token)
        external
        view
        override
        returns (uint256 multiplier, bool paused)
    {
        return (IB20Token(token).multiplier(), oraclePaused[token]);
    }

    /// @notice Pause a token's oracle while a corporate action is processed, as on mainnet.
    function setOraclePaused(address token, bool paused) external onlyRole(PAUSER_ROLE) {
        oraclePaused[token] = paused;
        emit OraclePausedSet(token, paused);
    }
}
