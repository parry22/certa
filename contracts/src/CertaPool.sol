// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ICertaPool} from "./interfaces/ICertaPool.sol";
import {IRiskManager} from "./interfaces/IRiskManager.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title CertaPool
/// @notice ERC-4626 vault of investor USDC that backs locks. Each lock reserves part of the
///         pool's capital; reserved capital cannot be withdrawn. Withdrawals go through a
///         queue with a notice period so capital backing open locks cannot run.
/// @dev Fees, seized deposits and cancellation costs are paid straight into this contract,
///      raising the share price. Standard ERC-4626 `withdraw`/`redeem` are disabled
///      (`maxWithdraw`/`maxRedeem` return 0); use `requestRedeem` then `claim`.
///      A claim pays the lower of the shares' value at request and at claim: queued shares
///      take losses but earn nothing, so queuing early to skip the notice gains nothing.
///      Claims may not push utilisation above the RiskManager cap; partial claims are allowed.
///      v1.2: HedgeVault (through the IHedgePool hooks) may send USDC to venues as hedge margin. That USDC still counts in
///      `totalAssets` (as `hedgeOutstanding`) until it is returned or written off as a loss,
///      but it cannot be claimed or drawn again: claims and draws only take USDC held here
///      and not reserved (`liquidFreeAssets`).
interface IPullPayerClaim {
    function claim(address token) external;
}

contract CertaPool is ICertaPool, ERC4626, AccessControl {
    using SafeERC20 for IERC20;

    uint256 internal constant MAX_NOTICE = 90 days;

    struct WithdrawalRequest {
        address owner;
        address receiver;
        uint256 shares;
        /// @notice Value of `shares` when requested; a claim never pays more (pro rata).
        uint256 assetsAtRequest;
        uint64 claimableAt;
        bool open;
    }

    uint256 public reservedAssets;
    mapping(uint256 lockId => uint256) public reserveOf;

    uint64 public withdrawalNotice;
    uint256 public nextRequestId = 1;
    mapping(uint256 requestId => WithdrawalRequest) public requests;
    /// @notice Shares held by the pool for open withdrawal requests (bear losses, not gains).
    uint256 public queuedShares;
    /// @notice Source of the utilisation cap applied to claims. Unset: claims are limited
    ///         only by free assets.
    IRiskManager public riskManager;
    /// @notice The only contract that may send USDC out as hedge margin (v1.2). Unset: none.
    address public hedgeVault;
    /// @notice USDC sent to venues as hedge margin and not yet returned or written off.
    uint256 public hedgeOutstanding;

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
    event RiskManagerSet(address riskManager);
    event DeferredCollected(address indexed from, uint256 amount);
    event HedgeVaultSet(address hedgeVault);
    event HedgeFunded(address indexed to, uint256 amount, uint256 hedgeOutstanding);
    event HedgeReturned(uint256 amount, uint256 principal, uint256 hedgeOutstanding);
    event HedgeWrittenOff(uint256 amount, uint256 hedgeOutstanding);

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
    error ClaimExceedsRequest(uint256 shares, uint256 requested);
    error UtilisationCapReached(uint256 assets, uint256 claimable);
    error NotHedgeVault();
    error HedgeOutstanding(uint256 amount);
    error InsufficientLiquidity(uint256 amount, uint256 liquidFree);
    error LossExceedsOutstanding(uint256 amount, uint256 hedgeOutstanding);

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

    /// @notice USDC held here plus hedge margin out at venues.
    function totalAssets() public view override(ERC4626, ICertaPool) returns (uint256) {
        return super.totalAssets() + hedgeOutstanding;
    }

    /// @notice USDC held here that no lock reserves: what claims and hedge draws may take.
    function liquidFreeAssets() public view returns (uint256) {
        uint256 held = IERC20(asset()).balanceOf(address(this));
        return held > reservedAssets ? held - reservedAssets : 0;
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
        requests[requestId] = WithdrawalRequest(
            msg.sender, receiver, shares, previewRedeem(shares), claimableAt, true
        );
        emit WithdrawalRequested(requestId, msg.sender, receiver, shares, claimableAt);
    }

    /// @notice Cancel a request. If the shares have gained value while queued, returns only
    ///         enough of them to be worth the value at request and burns the rest, so the
    ///         gain goes to the LPs who stayed (v1.2). Otherwise returns every share.
    function cancelWithdrawal(uint256 requestId) external {
        WithdrawalRequest storage r = _ownedOpenRequest(requestId);
        uint256 shares = r.shares;
        uint256 v = r.assetsAtRequest;
        uint256 back = shares;
        if (previewRedeem(shares) > v) {
            // Return b shares worth v once the other s - b are burned:
            //   b * A / (S - (s - b)) = v  =>  b = v * (S - s) / (A - v),
            // with A and S as ERC-4626 counts them (virtual offset included). A > v here.
            uint256 a = totalAssets() + 1;
            uint256 others = totalSupply() + 10 ** _decimalsOffset() - shares;
            back = Math.mulDiv(v, others, a - v);
        }
        r.open = false;
        queuedShares -= shares;
        if (back < shares) _burn(address(this), shares - back);
        _transfer(address(this), r.owner, back);
        emit WithdrawalCancelled(requestId);
    }

    /// @notice Redeem `shares` of a matured request (all or part). Pays the lower of their
    ///         value at request time and now.
    function claim(uint256 requestId, uint256 shares) external returns (uint256 assets) {
        WithdrawalRequest storage r = _ownedOpenRequest(requestId);
        if (block.timestamp < r.claimableAt) revert NoticeNotElapsed(r.claimableAt);
        if (shares == 0) revert ZeroShares();
        if (shares > r.shares) revert ClaimExceedsRequest(shares, r.shares);

        uint256 cap = Math.mulDiv(r.assetsAtRequest, shares, r.shares);
        assets = Math.min(previewRedeem(shares), cap);
        // Only USDC held here and not reserved can leave (none of the hedge margin at venues).
        uint256 free = liquidFreeAssets();
        if (assets > free) revert InsufficientFreeAssets(assets, free);
        uint256 limit = claimableUnderCap();
        if (assets > limit) revert UtilisationCapReached(assets, limit);

        r.shares -= shares;
        r.assetsAtRequest -= cap;
        if (r.shares == 0) r.open = false;
        queuedShares -= shares;
        _burn(address(this), shares);
        IERC20(asset()).safeTransfer(r.receiver, assets);
        emit Withdraw(msg.sender, r.receiver, r.owner, assets, shares);
        emit WithdrawalClaimed(requestId, r.receiver, shares, assets);
    }

    /// @notice Most assets that can leave now without utilisation exceeding the cap.
    function claimableUnderCap() public view returns (uint256) {
        if (address(riskManager) == address(0)) return freeAssets();
        uint256 total = totalAssets();
        // Need reserved * BPS <= (total - x) * cap, so x <= total - ceil(reserved * BPS / cap).
        uint256 minTotal = Math.mulDiv(
            reservedAssets, 10_000, riskManager.maxUtilisationBps(), Math.Rounding.Ceil
        );
        return total > minTotal ? total - minTotal : 0;
    }

    /// @notice Collect a deferred USDC payment owed to the pool by a Certa contract (if a
    ///         transfer to the pool ever failed). Anyone may call; funds only reach the pool.
    function collectDeferred(IPullPayerClaim from) external {
        uint256 before = IERC20(asset()).balanceOf(address(this));
        from.claim(asset());
        emit DeferredCollected(address(from), IERC20(asset()).balanceOf(address(this)) - before);
    }

    // ---------------------------------------------------------------- hedge margin (v1.2)

    /// @notice Send `amount` to a venue as hedge margin. HedgeVault checks the role, venue and
    ///         caps; the pool checks that the USDC is here and not reserved.
    function sendToHedge(address to, uint256 amount) external onlyHedgeVault {
        uint256 free = liquidFreeAssets();
        if (amount > free) revert InsufficientLiquidity(amount, free);
        hedgeOutstanding += amount;
        IERC20(asset()).safeTransfer(to, amount);
        emit HedgeFunded(to, amount, hedgeOutstanding);
    }

    /// @notice HedgeVault has just paid `amount` in. Up to what is outstanding it is margin
    ///         coming home; anything above is hedge profit (it raises the share price).
    function hedgeReturned(uint256 amount) external onlyHedgeVault returns (uint256 principal) {
        principal = Math.min(amount, hedgeOutstanding);
        hedgeOutstanding -= principal;
        emit HedgeReturned(amount, principal, hedgeOutstanding);
    }

    /// @notice A realised hedge loss: `amount` of the outstanding margin will not come back.
    function writeOffHedge(uint256 amount) external onlyHedgeVault {
        if (amount > hedgeOutstanding) revert LossExceedsOutstanding(amount, hedgeOutstanding);
        hedgeOutstanding -= amount;
        emit HedgeWrittenOff(amount, hedgeOutstanding);
    }

    /// @notice Set (or, with address(0), remove) the HedgeVault. Only with nothing
    ///         outstanding, so margin at venues is never orphaned.
    // address(0) is allowed on purpose: it switches hedge draws off.
    // forge-lint: disable-next-line(missing-zero-check)
    function setHedgeVault(address vault) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (hedgeOutstanding != 0) revert HedgeOutstanding(hedgeOutstanding);
        hedgeVault = vault;
        emit HedgeVaultSet(vault);
    }

    function setRiskManager(IRiskManager riskManager_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        riskManager = riskManager_;
        emit RiskManagerSet(address(riskManager_));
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

    modifier onlyHedgeVault() {
        _onlyHedgeVault();
        _;
    }

    function _onlyHedgeVault() internal view {
        // msg.sender is never address(0), so an unset vault matches no caller.
        if (msg.sender != hedgeVault) revert NotHedgeVault();
    }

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
