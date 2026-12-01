// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {ICollateralEscrow} from "./interfaces/ICollateralEscrow.sol";
import {ILockManager} from "./interfaces/ILockManager.sol";
import {PullPayer} from "./libraries/PullPayer.sol";
import {Roles} from "./libraries/Roles.sol";
import {Lock, LockStatus} from "./libraries/Types.sol";

/// @title Settlement
/// @notice At maturity, takes the customer's delivery and pays exactly the locked amount
///         from the settlement float. The payout never depends on the market rate at
///         settlement. Pausing never applies here: existing locks always settle.
/// @dev The float (USDC and EURC) is topped up by the treasury, which buys EURC through
///      StableFX ahead of maturities; the hedge covers the rate move. If the float is short
///      when a customer settles, the lock still settles: the customer's delivery is taken,
///      and the exact payout is recorded as owed to the receiver (claimable by them only,
///      once the float is refilled). A customer who delivers can never be defaulted.
///      Customers approve this contract for the token they deliver.
contract Settlement is AccessControl, PullPayer {
    using SafeERC20 for IERC20;
    using Checkpoints for Checkpoints.Trace208;

    ILockManager public immutable lockManager;
    ICollateralEscrow public immutable escrow;
    address public immutable pool;
    /// @notice The current default grace. A lock gets the larger of this and the grace in
    ///         force when it was created, so lowering it never shortens existing locks.
    uint64 public gracePeriod;
    /// @dev Grace at the end of each block in which it changed.
    Checkpoints.Trace208 internal _graceHistory;
    /// @dev Largest grace set during each block in which it changed.
    mapping(uint48 timestamp => uint64) internal _maxGraceInBlock;

    event LockSettled(
        uint256 indexed lockId,
        address indexed receiver,
        address receiveToken,
        uint256 receiveAmount,
        uint256 delivered
    );
    event LockDefaulted(uint256 indexed lockId, uint256 depositSeized);
    /// @notice The float was short at settlement; `amount` is owed to `receiver`.
    event PayoutOwed(
        uint256 indexed lockId, address indexed receiver, address token, uint256 amount
    );
    event FloatFunded(address indexed token, address indexed from, uint256 amount);
    event FloatWithdrawn(address indexed token, address indexed to, uint256 amount);
    event GracePeriodSet(uint64 gracePeriod);

    error LockNotActive(uint256 lockId);
    error NotMatured(uint64 maturity);
    error NotCustomerOrKeeper();
    error GraceNotElapsed(uint256 defaultableAt);
    error InsufficientFloat(address token, uint256 needed, uint256 available);
    error InvalidConfig();

    constructor(
        address admin,
        ILockManager lockManager_,
        ICollateralEscrow escrow_,
        address pool_,
        uint64 grace
    ) {
        if (pool_ == address(0)) revert InvalidConfig();
        lockManager = lockManager_;
        escrow = escrow_;
        pool = pool_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setGrace(grace);
    }

    /// @notice Settle a matured lock: pull the customer's delivery, pay the locked amount,
    ///         return the deposit. Callable by the customer or a keeper (auto-settle).
    function settle(uint256 lockId) external {
        Lock memory l = lockManager.getLock(lockId);
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        if (block.timestamp < l.maturity) revert NotMatured(l.maturity);
        if (msg.sender != l.customer && !hasRole(Roles.KEEPER, msg.sender)) {
            revert NotCustomerOrKeeper();
        }

        IERC20(l.deliverToken).safeTransferFrom(l.customer, address(this), l.deliverAmount);

        // Checked after taking the delivery: when delivering and receiving the same token
        // (never in v1, where pairs are USDC/X) the delivery counts toward the float.
        if (floatAvailable(l.receiveToken) >= l.receiveAmount) {
            _pay(IERC20(l.receiveToken), l.receiver, l.receiveAmount);
        } else {
            _defer(IERC20(l.receiveToken), l.receiver, l.receiveAmount);
            emit PayoutOwed(lockId, l.receiver, l.receiveToken, l.receiveAmount);
        }

        escrow.release(lockId, l.customer, l.deposit);
        lockManager.close(lockId, LockStatus.Settled);
        emit LockSettled(lockId, l.receiver, l.receiveToken, l.receiveAmount, l.deliverAmount);
    }

    /// @notice After maturity + grace with no delivery, seize the deposit to the pool.
    function settleDefault(uint256 lockId) external onlyRole(Roles.KEEPER) {
        Lock memory l = lockManager.getLock(lockId);
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        uint256 defaultAt = uint256(l.maturity) + graceFor(l.createdAt);
        if (block.timestamp < defaultAt) revert GraceNotElapsed(defaultAt);

        escrow.release(lockId, pool, l.deposit);
        lockManager.close(lockId, LockStatus.Defaulted);
        emit LockDefaulted(lockId, l.deposit);
    }

    // ---------------------------------------------------------------- float

    function fundFloat(IERC20 token, uint256 amount) external {
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit FloatFunded(address(token), msg.sender, amount);
    }

    function withdrawFloat(IERC20 token, uint256 amount, address to)
        external
        onlyRole(Roles.TREASURY)
    {
        uint256 available = floatAvailable(address(token));
        if (amount > available) revert InsufficientFloat(address(token), amount, available);
        token.safeTransfer(to, amount);
        emit FloatWithdrawn(address(token), to, amount);
    }

    /// @notice Float balance not owed to anyone as a deferred payment.
    function floatAvailable(address token) public view returns (uint256) {
        uint256 balance = IERC20(token).balanceOf(address(this));
        uint256 owed = totalClaimable[token];
        return balance > owed ? balance - owed : 0;
    }

    /// @notice How much the treasury must add before every owed payment can be claimed.
    function floatShortfall(address token) external view returns (uint256) {
        uint256 balance = IERC20(token).balanceOf(address(this));
        uint256 owed = totalClaimable[token];
        return owed > balance ? owed - balance : 0;
    }

    /// @notice Grace for a lock created at `createdAt`: the largest of the current grace, the
    ///         grace in force when its block began, and any grace set during that block.
    /// @dev Several changes can share a block with the lock's creation, in any order, so the
    ///      lock gets the largest value in force at any point in that block.
    function graceFor(uint64 createdAt) public view returns (uint64) {
        // casting is safe: block timestamps fit in uint48 for millions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint48 key = uint48(createdAt);
        uint256 g = gracePeriod;
        uint256 atBlockStart = key == 0 ? 0 : _graceHistory.upperLookup(key - 1);
        if (atBlockStart > g) g = atBlockStart;
        if (_maxGraceInBlock[key] > g) g = _maxGraceInBlock[key];
        // casting is safe: every stored grace is at most 30 days.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(g);
    }

    /// @notice When KEEPER may declare `lockId` defaulted.
    function defaultableAt(uint256 lockId) external view returns (uint256) {
        Lock memory l = lockManager.getLock(lockId);
        return uint256(l.maturity) + graceFor(l.createdAt);
    }

    function setGracePeriod(uint64 grace) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setGrace(grace);
    }

    function _setGrace(uint64 grace) internal {
        if (grace == 0 || grace > 30 days) revert InvalidConfig();
        gracePeriod = grace;
        // casting is safe: block.timestamp fits in uint48 for millions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint48 nowKey = uint48(block.timestamp);
        _graceHistory.push(nowKey, grace);
        if (grace > _maxGraceInBlock[nowKey]) _maxGraceInBlock[nowKey] = grace;
        emit GracePeriodSet(grace);
    }
}
