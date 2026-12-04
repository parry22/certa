// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Settlement} from "./Settlement.sol";
import {ICollateralEscrow} from "./interfaces/ICollateralEscrow.sol";
import {ILockManager} from "./interfaces/ILockManager.sol";
import {IWindowLockManager} from "./interfaces/IWindowLockManager.sol";
import {Lock, LockStatus} from "./libraries/Types.sol";
import {Drawdown} from "./libraries/WindowTypes.sol";

/// @title WindowSettlement
/// @notice Settlement for window locks (2026-12-04): Settlement unchanged (settle the remainder
///         at maturity, default it after the grace, the float, owed payouts, the grace
///         history), plus `drawdown`, which settles part of a window lock early inside its
///         window at the locked rate.
/// @dev Settlement's lock manager is immutable, so window locks need their own instance, bound
///      to WindowLockManager; it holds its own USDC and EURC float, which the treasury tops up
///      like Settlement's. Pausing never applies here: drawdowns and settlements always work.
contract WindowSettlement is Settlement {
    using SafeERC20 for IERC20;

    /// @notice Part of a window lock settled early: `delivered` taken from the customer,
    ///         `receiveAmount` paid (or owed, see PayoutOwed) to the receiver.
    event DrawdownSettled(
        uint256 indexed lockId,
        address indexed receiver,
        address receiveToken,
        uint256 receiveAmount,
        uint256 delivered
    );

    error NotCustomer();

    constructor(
        address admin,
        IWindowLockManager windowLockManager_,
        ICollateralEscrow escrow_,
        address pool_,
        uint64 grace
    ) Settlement(admin, ILockManager(address(windowLockManager_)), escrow_, pool_, grace) {}

    /// @notice Draw down `usdcAmount` of the lock's USDC leg now, at the locked rate: take the
    ///         customer's delivery for that part, pay the receiver, and return that share of
    ///         the deposit. Only the customer, only inside the window. Drawing everything that
    ///         is left settles the lock.
    function drawdown(uint256 lockId, uint256 usdcAmount) external returns (Drawdown memory d) {
        IWindowLockManager wlm = IWindowLockManager(address(lockManager));
        Lock memory l = wlm.getLock(lockId);
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        if (msg.sender != l.customer) revert NotCustomer();

        d = wlm.recordDrawdown(lockId, usdcAmount);
        IERC20(l.deliverToken).safeTransferFrom(l.customer, address(this), d.deliverAmount);
        // Checked after taking the delivery, as in settle.
        if (floatAvailable(l.receiveToken) >= d.receiveAmount) {
            _pay(IERC20(l.receiveToken), l.receiver, d.receiveAmount);
        } else {
            _defer(IERC20(l.receiveToken), l.receiver, d.receiveAmount);
            emit PayoutOwed(lockId, l.receiver, l.receiveToken, d.receiveAmount);
        }
        emit DrawdownSettled(lockId, l.receiver, l.receiveToken, d.receiveAmount, d.deliverAmount);
    }
}
