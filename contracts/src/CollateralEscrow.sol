// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ICollateralEscrow} from "./interfaces/ICollateralEscrow.sol";
import {PullPayer} from "./libraries/PullPayer.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title CollateralEscrow
/// @notice Holds each lock's USDC deposit. Only LockManager and Settlement (OPERATOR) can
///         record or release deposits; nobody else can move them.
contract CollateralEscrow is ICollateralEscrow, AccessControl, PullPayer {
    IERC20 public immutable usdc;

    mapping(uint256 lockId => uint256) public depositOf;
    uint256 public totalHeld;

    event DepositRecorded(uint256 indexed lockId, uint256 amount);
    event DepositReleased(
        uint256 indexed lockId, address indexed to, uint256 amount, uint256 remaining
    );

    error DepositExists(uint256 lockId);
    error DepositNotFunded(uint256 expected, uint256 balance);
    error ExceedsDeposit(uint256 requested, uint256 held);

    constructor(IERC20 usdc_, address admin) {
        usdc = usdc_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Record a deposit that the operator has just transferred in.
    function recordDeposit(uint256 lockId, uint256 amount) external onlyRole(Roles.OPERATOR) {
        if (depositOf[lockId] != 0) revert DepositExists(lockId);
        uint256 needed = totalHeld + totalClaimable[address(usdc)] + amount;
        uint256 balance = usdc.balanceOf(address(this));
        if (balance < needed) revert DepositNotFunded(needed, balance);
        depositOf[lockId] = amount;
        totalHeld += amount;
        emit DepositRecorded(lockId, amount);
    }

    /// @notice Pay `amount` of a lock's deposit to `to` (customer refund, or pool on seizure).
    function release(uint256 lockId, address to, uint256 amount) external onlyRole(Roles.OPERATOR) {
        uint256 held = depositOf[lockId];
        if (amount > held) revert ExceedsDeposit(amount, held);
        depositOf[lockId] = held - amount;
        totalHeld -= amount;
        _pay(usdc, to, amount);
        emit DepositReleased(lockId, to, amount, held - amount);
    }
}
