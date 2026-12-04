// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ICertaPool} from "../interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../interfaces/IFeeRouter.sol";
import {IRiskManager} from "../interfaces/IRiskManager.sol";
import {B20NavOracle} from "../stocks/B20NavOracle.sol";
import {StockLockManager} from "../stocks/StockLockManager.sol";
import {StockLock, StockLockStatus} from "../stocks/StockTypes.sol";

/// @title SandboxStockLockManager
/// @notice StockLockManager for the Base Sepolia demo only: adds time travel, so a demo lock
///         can mature (or pass its default grace) without waiting. Nobody can move a real
///         chain's clock, so the sandbox moves the lock's maturity earlier instead.
/// @dev Never deployed outside Base Sepolia and the local chain: the constructor refuses
///      any other chain. Only the sandbox deploy script and its tests may name it
///      (scripts/check-sandbox-isolation.sh).
contract SandboxStockLockManager is StockLockManager {
    /// @notice Moves maturities earlier. Held by the demo's operator key only.
    bytes32 public constant TIME_TRAVEL = keccak256("certa.role.TIME_TRAVEL");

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
        B20NavOracle oracle_,
        IFeeRouter feeRouter_,
        Params memory params_
    ) StockLockManager(admin, usdc_, escrow_, pool_, risk_, oracle_, feeRouter_, params_) {
        if (block.chainid != BASE_SEPOLIA && block.chainid != LOCAL) {
            revert SandboxOnly(block.chainid);
        }
    }

    /// @notice Move an active lock's maturity to `newMaturity`, which must be earlier than
    ///         its current one. An earnings event after the new maturity moves with it.
    function advanceMaturity(uint256 lockId, uint64 newMaturity) external onlyRole(TIME_TRAVEL) {
        StockLock storage l = _locks[lockId];
        if (l.status != StockLockStatus.Active) revert LockNotActive(lockId);
        uint64 old = l.maturity;
        if (newMaturity >= old) revert NotEarlier(old, newMaturity);
        l.maturity = newMaturity;
        if (l.eventTime > newMaturity) l.eventTime = newMaturity;
        emit MaturityAdvanced(lockId, old, newMaturity);
    }
}
