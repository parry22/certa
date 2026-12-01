// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ICertaPool} from "./interfaces/ICertaPool.sol";
import {IRiskManager} from "./interfaces/IRiskManager.sol";
import {Roles} from "./libraries/Roles.sol";
import {Side} from "./libraries/Types.sol";

/// @title RiskManager
/// @notice Hard limits on new locks and the pause switch. Limits are in USDC minor units.
///         Pausing stops new locks only: nothing here is consulted when settling.
contract RiskManager is IRiskManager, AccessControl {
    uint256 internal constant BPS = 10_000;

    bytes32 public constant LIMIT_PER_LOCK = "PER_LOCK";
    bytes32 public constant LIMIT_PER_CUSTOMER = "PER_CUSTOMER";
    bytes32 public constant LIMIT_NET_PER_PAIR = "NET_PER_PAIR";
    bytes32 public constant LIMIT_POOL_UTILISATION = "POOL_UTILISATION";

    struct Limits {
        uint256 maxPerLock;
        uint256 maxPerCustomer;
        uint256 maxNetPerPair;
        uint16 maxUtilisationBps;
    }

    ICertaPool public immutable pool;
    Limits public limits;
    bool public paused;
    mapping(bytes32 pairId => bool) public pairPaused;
    mapping(address customer => uint256) public customerExposure;
    /// @notice Signed: positive when customers, net, sell base (USDC) to us.
    mapping(bytes32 pairId => int256) public netExposure;

    event LimitsSet(
        uint256 maxPerLock, uint256 maxPerCustomer, uint256 maxNetPerPair, uint16 maxUtilisationBps
    );
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event PairPaused(bytes32 indexed pairId, address indexed by);
    event PairUnpaused(bytes32 indexed pairId, address indexed by);
    event ExposureChanged(
        bytes32 indexed pairId,
        address indexed customer,
        int256 netExposure,
        uint256 customerExposure
    );

    error NewLocksPaused();
    error PairIsPaused(bytes32 pairId);
    /// @param limit which limit, in plain words: PER_LOCK, PER_CUSTOMER, NET_PER_PAIR, POOL_UTILISATION.
    error LimitExceeded(bytes32 limit, uint256 attempted, uint256 max);
    error InvalidLimits();
    error Unauthorized();

    constructor(address admin, ICertaPool pool_, Limits memory limits_) {
        pool = pool_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setLimits(limits_);
    }

    // ---------------------------------------------------------------- limits & pause

    function setLimits(Limits calldata limits_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setLimits(limits_);
    }

    function pause() external {
        _onlyPauser();
        paused = true;
        emit Paused(msg.sender);
    }

    function pausePair(bytes32 pairId) external {
        _onlyPauser();
        pairPaused[pairId] = true;
        emit PairPaused(pairId, msg.sender);
    }

    /// @notice Unpausing is deliberately ADMIN-only (the multisig), unlike pausing.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function unpausePair(bytes32 pairId) external onlyRole(DEFAULT_ADMIN_ROLE) {
        pairPaused[pairId] = false;
        emit PairUnpaused(pairId, msg.sender);
    }

    /// @notice The utilisation cap. CertaPool also applies it to withdrawal claims.
    function maxUtilisationBps() external view returns (uint16) {
        return limits.maxUtilisationBps;
    }

    // ---------------------------------------------------------------- checks

    /// @notice Reverts with the first limit a new lock would breach. Read-only, for the API.
    function checkNewLock(
        address customer,
        bytes32 pairId,
        Side side,
        uint256 usdcNotional,
        uint256 reserve
    ) public view {
        if (paused) revert NewLocksPaused();
        if (pairPaused[pairId]) revert PairIsPaused(pairId);
        Limits memory l = limits;
        if (usdcNotional > l.maxPerLock) {
            revert LimitExceeded(LIMIT_PER_LOCK, usdcNotional, l.maxPerLock);
        }

        uint256 customerAfter = customerExposure[customer] + usdcNotional;
        if (customerAfter > l.maxPerCustomer) {
            revert LimitExceeded(LIMIT_PER_CUSTOMER, customerAfter, l.maxPerCustomer);
        }

        int256 netAfter = netExposure[pairId] + _signed(side, usdcNotional);
        // casting is safe: |netAfter| is a sum of amounts each capped at uint128 by the limits,
        // far from int256's bounds.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 absNet = netAfter >= 0 ? uint256(netAfter) : uint256(-netAfter);
        if (absNet > l.maxNetPerPair) {
            revert LimitExceeded(LIMIT_NET_PER_PAIR, absNet, l.maxNetPerPair);
        }

        uint256 total = pool.totalAssets();
        uint256 reservedAfter = pool.reservedAssets() + reserve;
        if (reservedAfter * BPS > total * l.maxUtilisationBps) {
            uint256 utilBps = total == 0 ? type(uint256).max : (reservedAfter * BPS) / total;
            revert LimitExceeded(LIMIT_POOL_UTILISATION, utilBps, l.maxUtilisationBps);
        }
    }

    function registerLock(
        address customer,
        bytes32 pairId,
        Side side,
        uint256 usdcNotional,
        uint256 reserve
    ) external onlyRole(Roles.OPERATOR) {
        checkNewLock(customer, pairId, side, usdcNotional, reserve);
        customerExposure[customer] += usdcNotional;
        netExposure[pairId] += _signed(side, usdcNotional);
        emit ExposureChanged(pairId, customer, netExposure[pairId], customerExposure[customer]);
    }

    function releaseLock(address customer, bytes32 pairId, Side side, uint256 usdcNotional)
        external
        onlyRole(Roles.OPERATOR)
    {
        customerExposure[customer] -= usdcNotional;
        netExposure[pairId] -= _signed(side, usdcNotional);
        emit ExposureChanged(pairId, customer, netExposure[pairId], customerExposure[customer]);
    }

    // ---------------------------------------------------------------- internal

    function _signed(Side side, uint256 amount) internal pure returns (int256) {
        // casting to int256 is safe: amounts are lock notionals already checked against
        // maxPerLock, which _setLimits keeps at or below uint128.
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 a = int256(amount);
        return side == Side.SELL_BASE ? a : -a;
    }

    function _setLimits(Limits memory l) internal {
        if (
            l.maxPerLock == 0 || l.maxPerCustomer < l.maxPerLock || l.maxNetPerPair == 0
                || l.maxUtilisationBps == 0 || l.maxUtilisationBps > BPS
        ) revert InvalidLimits();
        // Amounts are cast to int256 for net exposure; keep them far from overflow.
        if (l.maxPerCustomer > type(uint128).max || l.maxNetPerPair > type(uint128).max) {
            revert InvalidLimits();
        }
        limits = l;
        emit LimitsSet(l.maxPerLock, l.maxPerCustomer, l.maxNetPerPair, l.maxUtilisationBps);
    }

    function _onlyPauser() internal view {
        if (!hasRole(Roles.PAUSER, msg.sender) && !hasRole(Roles.RISK, msg.sender)) {
            revert Unauthorized();
        }
    }
}
