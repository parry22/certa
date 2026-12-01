// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICertaPool} from "./interfaces/ICertaPool.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title CertaPool
/// @notice ERC-4626 vault of investor USDC that backs locks. Each lock reserves part of the
///         pool's capital; reserved capital cannot be withdrawn. Withdrawals go through a
///         queue with a notice period so capital backing open locks cannot run.
/// @dev Fees, seized deposits and cancellation costs are paid straight into this contract,
///      raising the share price. Standard ERC-4626 `withdraw`/`redeem` are disabled
///      (`maxWithdraw`/`maxRedeem` return 0); use `requestRedeem` then `claim`.
contract CertaPool is ICertaPool, ERC4626, AccessControl {
    using SafeERC20 for IERC20;

    uint256 internal constant MAX_NOTICE = 90 days;

    struct WithdrawalRequest {
        address owner;
        address receiver;
        uint256 shares;
        uint64 claimableAt;
        bool open;
    }

    uint256 public reservedAssets;
    mapping(uint256 lockId => uint256) public reserveOf;

    uint64 public withdrawalNotice;
    uint256 public nextRequestId = 1;
    mapping(uint256 requestId => WithdrawalRequest) public requests;
    /// @notice Shares held by the pool for open withdrawal requests (still bear gains and losses).
    uint256 public queuedShares;

    event Reserved(uint256 indexed lockId, uint256 amount, uint256 reservedAssets);
    event ReserveReleased(uint256 indexed lockId, uint256 amount, uint256 reservedAssets);
    event WithdrawalRequested(
        uint256 indexed requestId,
        address indexed owner,
        address receiver,
        uint256 shares,
        uint64 claimableAt
    );
    event WithdrawalCancelled(uint256 indexed requestId);
    event WithdrawalClaimed(
        uint256 indexed requestId, address indexed receiver, uint256 shares, uint256 assets
    );
    event WithdrawalNoticeSet(uint64 notice);

    error ReserveExceedsAssets(uint256 requested, uint256 available);
    error ReserveExists(uint256 lockId);
    error NoReserve(uint256 lockId);
    error UseRequestRedeem();
    error ZeroShares();
    error ZeroReceiver();
    error NotRequestOwner();
    error RequestNotOpen();
    error NoticeNotElapsed(uint64 claimableAt);
    error InsufficientFreeAssets(uint256 needed, uint256 free);
    error InvalidNotice();

    constructor(IERC20 usdc, address admin, uint64 notice)
        ERC20("Certa Pool USDC", "cpUSDC")
        ERC4626(IERC20Metadata(address(usdc)))
    {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setNotice(notice);
    }

    // ---------------------------------------------------------------- reserves (OPERATOR)

    function reserve(uint256 lockId, uint256 amount) external onlyRole(Roles.OPERATOR) {
        if (reserveOf[lockId] != 0) revert ReserveExists(lockId);
        uint256 total = totalAssets();
        if (reservedAssets + amount > total) {
            revert ReserveExceedsAssets(reservedAssets + amount, total);
        }
        reserveOf[lockId] = amount;
        reservedAssets += amount;
        emit Reserved(lockId, amount, reservedAssets);
    }

    function releaseReserve(uint256 lockId) external onlyRole(Roles.OPERATOR) {
        uint256 amount = reserveOf[lockId];
        if (amount == 0) revert NoReserve(lockId);
        reserveOf[lockId] = 0;
        reservedAssets -= amount;
        emit ReserveReleased(lockId, amount, reservedAssets);
    }

    function totalAssets() public view override(ERC4626, ICertaPool) returns (uint256) {
        return super.totalAssets();
    }

    /// @notice Assets not backing any lock.
    function freeAssets() public view returns (uint256) {
        uint256 total = totalAssets();
        return total > reservedAssets ? total - reservedAssets : 0;
    }

    /// @notice Reserved assets / total assets, in basis points.
    function utilisationBps() external view returns (uint256) {
        uint256 total = totalAssets();
        return total == 0 ? 0 : (reservedAssets * 10_000) / total;
    }

    // ---------------------------------------------------------------- withdrawal queue

    function requestRedeem(uint256 shares, address receiver) external returns (uint256 requestId) {
        if (shares == 0) revert ZeroShares();
        if (receiver == address(0)) revert ZeroReceiver();
        _transfer(msg.sender, address(this), shares);
        queuedShares += shares;
        requestId = nextRequestId++;
        uint64 claimableAt = uint64(block.timestamp) + withdrawalNotice;
        requests[requestId] = WithdrawalRequest(msg.sender, receiver, shares, claimableAt, true);
        emit WithdrawalRequested(requestId, msg.sender, receiver, shares, claimableAt);
    }

    function cancelWithdrawal(uint256 requestId) external {
        WithdrawalRequest storage r = _ownedOpenRequest(requestId);
        r.open = false;
        queuedShares -= r.shares;
        _transfer(address(this), r.owner, r.shares);
        emit WithdrawalCancelled(requestId);
    }

    /// @notice Redeem a matured request at the share price at claim time.
    function claim(uint256 requestId) external returns (uint256 assets) {
        WithdrawalRequest storage r = _ownedOpenRequest(requestId);
        if (block.timestamp < r.claimableAt) revert NoticeNotElapsed(r.claimableAt);
        assets = previewRedeem(r.shares);
        uint256 free = freeAssets();
        if (assets > free) revert InsufficientFreeAssets(assets, free);
        r.open = false;
        queuedShares -= r.shares;
        _burn(address(this), r.shares);
        IERC20(asset()).safeTransfer(r.receiver, assets);
        emit Withdraw(msg.sender, r.receiver, r.owner, assets, r.shares);
        emit WithdrawalClaimed(requestId, r.receiver, r.shares, assets);
    }

    function setWithdrawalNotice(uint64 notice) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setNotice(notice);
    }

    // ---------------------------------------------------------------- ERC-4626 overrides

    function maxWithdraw(address) public pure override returns (uint256) {
        return 0;
    }

    function maxRedeem(address) public pure override returns (uint256) {
        return 0;
    }

    function withdraw(uint256, address, address) public pure override returns (uint256) {
        revert UseRequestRedeem();
    }

    function redeem(uint256, address, address) public pure override returns (uint256) {
        revert UseRequestRedeem();
    }

    /// @dev Virtual shares offset defends the first depositor against inflation attacks.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    // ---------------------------------------------------------------- internal

    function _ownedOpenRequest(uint256 requestId)
        internal
        view
        returns (WithdrawalRequest storage r)
    {
        r = requests[requestId];
        if (!r.open) revert RequestNotOpen();
        if (r.owner != msg.sender) revert NotRequestOwner();
    }

    function _setNotice(uint64 notice) internal {
        if (notice > MAX_NOTICE) revert InvalidNotice();
        withdrawalNotice = notice;
        emit WithdrawalNoticeSet(notice);
    }
}
