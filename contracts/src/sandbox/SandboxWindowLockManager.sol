// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {WindowLockManager, ILockManagerConfig} from "../WindowLockManager.sol";
import {Lock, LockStatus} from "../libraries/Types.sol";
import {Window} from "../libraries/WindowTypes.sol";

/// @title SandboxWindowLockManager
/// @notice WindowLockManager for the developer sandbox only: time travel for window locks, as
///         SandboxLockManager has for regular locks (Phase 5, decision X7). Nobody can move a
///         real chain's clock, so the sandbox moves the lock's whole schedule earlier: the
///         window start and the maturity shift back by the same amount, keeping the window's
///         length. Moving the window start to now opens the window; moving the midpoint to
///         now puts the lock mid-window; moving the maturity to now matures it.
/// @dev Never deployed outside Arc testnet and the local chain: the constructor refuses any
///      other chain. Only the sandbox window deploy script names it.
contract SandboxWindowLockManager is WindowLockManager {
    /// @notice Moves schedules earlier. Held by the sandbox API's keeper key only.
    bytes32 public constant TIME_TRAVEL = keccak256("certa.role.TIME_TRAVEL");

    uint256 internal constant ARC_TESTNET = 5_042_002;
    uint256 internal constant LOCAL = 31_337;

    /// @dev Same event as SandboxLockManager's, so one indexer handler mirrors both.
    event MaturityAdvanced(uint256 indexed lockId, uint64 fromMaturity, uint64 toMaturity);
    event WindowAdvanced(uint256 indexed lockId, uint64 fromWindowStart, uint64 toWindowStart);

    error SandboxOnly(uint256 chainId);
    error NotEarlier(uint64 maturity, uint64 requested);

    constructor(address admin, ILockManagerConfig lockManager_)
        WindowLockManager(admin, lockManager_)
    {
        if (block.chainid != ARC_TESTNET && block.chainid != LOCAL) {
            revert SandboxOnly(block.chainid);
        }
    }

    /// @notice Move an active window lock's maturity to `newMaturity` (earlier than now set),
    ///         and its window start back by the same amount (not below zero). A time in the
    ///         past is allowed: maturity minus the grace makes the lock defaultable at once.
    function advanceMaturity(uint256 lockId, uint64 newMaturity) external onlyRole(TIME_TRAVEL) {
        Lock storage l = _locks[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        uint64 old = l.maturity;
        if (newMaturity >= old) revert NotEarlier(old, newMaturity);
        uint64 shift = old - newMaturity;
        Window storage w = _windows[lockId];
        uint64 oldStart = w.windowStart;
        uint64 newStart = oldStart > shift ? oldStart - shift : 0;
        l.maturity = newMaturity;
        w.windowStart = newStart;
        emit MaturityAdvanced(lockId, old, newMaturity);
        emit WindowAdvanced(lockId, oldStart, newStart);
    }
}
