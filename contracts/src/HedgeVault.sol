// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHedgePool} from "./interfaces/IHedgePool.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title HedgeVault
/// @notice Lets the hedging engine move pool USDC to venues as hedge margin (v1.2), and back.
///         - Only HEDGER draws, and only to venue deposit addresses ADMIN has allowlisted.
///         - At most `maxOutstandingBps` of pool assets may be out at once (default 20%), and
///           at most `dailyDrawBps` drawn per UTC day (default 5%, gross: repaying does not
///           free room the same day).
///         - Money at a venue still counts as pool assets, so LP share prices do not jump.
///           A loss is booked only when realised, by ADMIN (`recordLoss`); a return above
///           what is outstanding is hedge profit and raises the share price.
///         - PAUSER or RISK can stop draws; only ADMIN restarts them. Repaying always works.
/// @dev The USDC goes straight from the pool to the venue; this contract never holds any.
///      The new-locks pause in RiskManager does not stop draws: the risk monitor pauses on a
///      margin breach, and the top-up that fixes the breach must still go through.
contract HedgeVault is AccessControl {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    /// @notice Hard bound on `maxOutstandingBps`: never more than half the pool at venues.
    uint16 public constant MAX_OUTSTANDING_LIMIT_BPS = 5000;

    IERC20 public immutable usdc;
    IHedgePool public immutable pool;

    uint16 public maxOutstandingBps;
    uint16 public dailyDrawBps;
    bool public drawsPaused;
    mapping(address venue => bool) public isVenue;
    /// @notice Gross USDC drawn on each UTC day (day = timestamp / 1 days).
    mapping(uint256 day => uint256) public drawnOn;

    event Drawn(address indexed venue, uint256 amount, uint256 outstanding, uint256 drawnToday);
    event Repaid(address indexed from, uint256 amount, uint256 principal, uint256 profit);
    event LossRecorded(uint256 amount, bytes32 indexed ref, uint256 outstanding);
    event VenueSet(address indexed venue, bool allowed);
    event CapsSet(uint16 maxOutstandingBps, uint16 dailyDrawBps);
    event DrawsPausedSet(bool paused, address indexed by);

    error InvalidConfig();
    error ZeroAmount();
    error VenueNotAllowed(address venue);
    error DrawsPaused();
    error NotPauser();
    error OutstandingCapExceeded(uint256 amount, uint256 room);
    error DailyCapExceeded(uint256 amount, uint256 room);

    constructor(
        address admin,
        IERC20 usdc_,
        IHedgePool pool_,
        uint16 maxOutstandingBps_,
        uint16 dailyDrawBps_
    ) {
        if (
            address(usdc_) == address(0) || address(pool_) == address(0)
                || pool_.asset() != address(usdc_)
        ) revert InvalidConfig();
        usdc = usdc_;
        pool = pool_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setCaps(maxOutstandingBps_, dailyDrawBps_);
    }

    // ---------------------------------------------------------------- HEDGER

    /// @notice Send `amount` of pool USDC to an allowlisted venue deposit address.
    function draw(address venue, uint256 amount) external onlyRole(Roles.HEDGER) {
        if (drawsPaused) revert DrawsPaused();
        if (!isVenue[venue]) revert VenueNotAllowed(venue);
        if (amount == 0) revert ZeroAmount();
        (uint256 totalRoom, uint256 dayRoom) = _rooms();
        if (amount > totalRoom) revert OutstandingCapExceeded(amount, totalRoom);
        if (amount > dayRoom) revert DailyCapExceeded(amount, dayRoom);

        uint256 today = drawnOn[_day()] += amount;
        pool.sendToHedge(venue, amount);
        emit Drawn(venue, amount, pool.hedgeOutstanding(), today);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Return hedge margin (and any profit) to the pool. Pulls `amount` USDC from the
    ///         caller straight into the pool. Anyone may call: it only adds money.
    function repay(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        usdc.safeTransferFrom(msg.sender, address(pool), amount);
        uint256 principal = pool.hedgeReturned(amount);
        emit Repaid(msg.sender, amount, principal, amount - principal);
    }

    // ---------------------------------------------------------------- ADMIN and pausers

    /// @notice Book a realised hedge loss: `amount` drawn will not come back. Lowers the
    ///         pool's share price. `ref` points to the incident record.
    function recordLoss(uint256 amount, bytes32 ref) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (amount == 0) revert ZeroAmount();
        pool.writeOffHedge(amount);
        emit LossRecorded(amount, ref, pool.hedgeOutstanding());
    }

    function setVenue(address venue, bool allowed) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (venue == address(0)) revert InvalidConfig();
        isVenue[venue] = allowed;
        emit VenueSet(venue, allowed);
    }

    function setCaps(uint16 maxOutstandingBps_, uint16 dailyDrawBps_)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        _setCaps(maxOutstandingBps_, dailyDrawBps_);
    }

    function pauseDraws() external {
        if (!hasRole(Roles.PAUSER, msg.sender) && !hasRole(Roles.RISK, msg.sender)) {
            revert NotPauser();
        }
        drawsPaused = true;
        emit DrawsPausedSet(true, msg.sender);
    }

    function unpauseDraws() external onlyRole(DEFAULT_ADMIN_ROLE) {
        drawsPaused = false;
        emit DrawsPausedSet(false, msg.sender);
    }

    // ---------------------------------------------------------------- views

    /// @notice USDC currently out at venues.
    function outstanding() external view returns (uint256) {
        return pool.hedgeOutstanding();
    }

    /// @notice The most HEDGER could draw right now (caps, pause and pool liquidity).
    function drawableNow() external view returns (uint256 room) {
        if (drawsPaused) return 0;
        (uint256 totalRoom, uint256 dayRoom) = _rooms();
        room = totalRoom < dayRoom ? totalRoom : dayRoom;
        uint256 liquid = pool.liquidFreeAssets();
        if (liquid < room) room = liquid;
    }

    // ---------------------------------------------------------------- internal

    function _rooms() internal view returns (uint256 totalRoom, uint256 dayRoom) {
        uint256 total = pool.totalAssets();
        uint256 maxOut = (total * maxOutstandingBps) / BPS;
        uint256 out = pool.hedgeOutstanding();
        totalRoom = maxOut > out ? maxOut - out : 0;
        uint256 maxDay = (total * dailyDrawBps) / BPS;
        uint256 today = drawnOn[_day()];
        dayRoom = maxDay > today ? maxDay - today : 0;
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
    }

    function _setCaps(uint16 maxOut, uint16 daily) internal {
        if (maxOut > MAX_OUTSTANDING_LIMIT_BPS || daily == 0 || daily > maxOut) {
            revert InvalidConfig();
        }
        maxOutstandingBps = maxOut;
        dailyDrawBps = daily;
        emit CapsSet(maxOut, daily);
    }
}
