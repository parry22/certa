// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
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
///      StableFX ahead of maturities; the hedge covers the rate move. If the float is short,
///      `settle` reverts (InsufficientFloat) and the risk monitor alerts.
///      Customers approve this contract for the token they deliver.
contract Settlement is AccessControl, PullPayer {
    using SafeERC20 for IERC20;

    ILockManager public immutable lockManager;
    ICollateralEscrow public immutable escrow;
    address public immutable pool;
    uint64 public gracePeriod;

    event LockSettled(
        uint256 indexed lockId,
        address indexed receiver,
        address receiveToken,
        uint256 receiveAmount,
        uint256 delivered
    );
    event LockDefaulted(uint256 indexed lockId, uint256 depositSeized);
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

        uint256 available = floatAvailable(l.receiveToken);
        if (available < l.receiveAmount) {
            revert InsufficientFloat(l.receiveToken, l.receiveAmount, available);
        }
        _pay(IERC20(l.receiveToken), l.receiver, l.receiveAmount);

        escrow.release(lockId, l.customer, l.deposit);
        lockManager.close(lockId, LockStatus.Settled);
        emit LockSettled(lockId, l.receiver, l.receiveToken, l.receiveAmount, l.deliverAmount);
    }

    /// @notice After maturity + grace with no delivery, seize the deposit to the pool.
    function settleDefault(uint256 lockId) external onlyRole(Roles.KEEPER) {
        Lock memory l = lockManager.getLock(lockId);
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        uint256 defaultableAt = uint256(l.maturity) + gracePeriod;
        if (block.timestamp < defaultableAt) revert GraceNotElapsed(defaultableAt);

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
        return IERC20(token).balanceOf(address(this)) - totalClaimable[token];
    }

    function setGracePeriod(uint64 grace) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setGrace(grace);
    }

    function _setGrace(uint64 grace) internal {
        if (grace == 0 || grace > 30 days) revert InvalidConfig();
        gracePeriod = grace;
        emit GracePeriodSet(grace);
    }
}
