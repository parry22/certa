// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LockManager} from "../LockManager.sol";
import {ICertaPool} from "../interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../interfaces/IFeeRouter.sol";
import {IOracleAdapter} from "../interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../interfaces/IRiskManager.sol";
import {Lock, LockStatus} from "../libraries/Types.sol";

/// @title SandboxLockManager
/// @notice LockManager for the developer sandbox only (Phase 5, decision X7): adds time
///         travel, so a test lock can mature, or pass its default grace, without waiting.
///         Nobody can move a real chain's clock, so the sandbox moves the lock's maturity
///         earlier instead; Settlement then treats it as matured or defaultable as usual.
/// @dev Never deployed outside Arc testnet, Base Sepolia (the Stock Locks demo) and the local
///      chain: the constructor refuses any other chain. It has its own deployment (deployments/<chainId>-sandbox.json),
///      so the main testnet deployment keeps the production LockManager bytecode.
contract SandboxLockManager is LockManager {
    /// @notice Moves maturities earlier. Held by the sandbox API's keeper key only.
    bytes32 public constant TIME_TRAVEL = keccak256("certa.role.TIME_TRAVEL");

    uint256 internal constant ARC_TESTNET = 5_042_002;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant LOCAL = 31_337;

    event MaturityAdvanced(uint256 indexed lockId, uint64 fromMaturity, uint64 toMaturity);

    error SandboxOnly(uint256 chainId);
    error NotEarlier(uint64 maturity, uint64 requested);

    constructor(
        address admin,
        IERC20 usdc_,
        ICollateralEscrow escrow_,
        ICertaPool pool_,
        IRiskManager risk_,
        IOracleAdapter oracle_,
        IFeeRouter feeRouter_,
        Params memory params_
    ) LockManager(admin, usdc_, escrow_, pool_, risk_, oracle_, feeRouter_, params_) {
        if (block.chainid != ARC_TESTNET && block.chainid != BASE_SEPOLIA && block.chainid != LOCAL)
        {
            revert SandboxOnly(block.chainid);
        }
    }

    /// @notice Move an active lock's maturity to `newMaturity`, which must be earlier than
    ///         its current one. A time in the past is allowed: maturity minus the grace makes
    ///         the lock defaultable at once.
    function advanceMaturity(uint256 lockId, uint64 newMaturity) external onlyRole(TIME_TRAVEL) {
        Lock storage l = _locks[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        uint64 old = l.maturity;
        if (newMaturity >= old) revert NotEarlier(old, newMaturity);
        l.maturity = newMaturity;
        emit MaturityAdvanced(lockId, old, newMaturity);
    }
}
