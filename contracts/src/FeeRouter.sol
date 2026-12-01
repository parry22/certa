// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IFeeRouter} from "./interfaces/IFeeRouter.sol";
import {PullPayer} from "./libraries/PullPayer.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title FeeRouter
/// @notice Splits each lock's USDC fee: `poolShareBps` to the pool (raising its share price),
///         the rest to the protocol treasury, with the partner's revenue share carved out of
///         the protocol part. v1 default: 50% pool / 50% protocol.
contract FeeRouter is IFeeRouter, AccessControl, PullPayer {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;

    struct Partner {
        address payout;
        uint16 shareBps;
        bool active;
    }

    IERC20 public immutable usdc;
    address public immutable pool;
    address public treasury;
    uint16 public poolShareBps;
    mapping(bytes32 partnerId => Partner) public partners;

    event FeeDistributed(
        uint256 indexed lockId,
        bytes32 indexed partnerId,
        uint256 fee,
        uint256 toPool,
        uint256 toProtocol,
        uint256 toPartner
    );
    event PartnerSet(bytes32 indexed partnerId, address payout, uint16 shareBps, bool active);
    event TreasurySet(address treasury);
    event PoolShareSet(uint16 poolShareBps);

    error InvalidConfig();
    error FeeNotFunded(uint256 fee, uint256 balance);

    constructor(
        IERC20 usdc_,
        address pool_,
        address treasury_,
        address admin,
        uint16 poolShareBps_
    ) {
        if (pool_ == address(0)) revert InvalidConfig();
        usdc = usdc_;
        pool = pool_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setTreasury(treasury_);
        _setPoolShare(poolShareBps_);
    }

    /// @notice Split a fee the operator has just transferred in.
    function distribute(uint256 lockId, uint256 fee, bytes32 partnerId)
        external
        onlyRole(Roles.OPERATOR)
    {
        uint256 balance = usdc.balanceOf(address(this)) - totalClaimable[address(usdc)];
        if (balance < fee) revert FeeNotFunded(fee, balance);

        uint256 toPool = (fee * poolShareBps) / BPS;
        uint256 toProtocol = fee - toPool;
        uint256 toPartner;
        Partner memory p = partners[partnerId];
        if (partnerId != bytes32(0) && p.active) {
            toPartner = (toProtocol * p.shareBps) / BPS;
            toProtocol -= toPartner;
        }
        if (toPool != 0) usdc.safeTransfer(pool, toPool);
        _pay(usdc, treasury, toProtocol);
        _pay(usdc, p.payout, toPartner);
        emit FeeDistributed(lockId, partnerId, fee, toPool, toProtocol, toPartner);
    }

    function setPartner(bytes32 partnerId, address payout, uint16 shareBps, bool active)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (partnerId == bytes32(0) || shareBps > BPS || (active && payout == address(0))) {
            revert InvalidConfig();
        }
        partners[partnerId] = Partner(payout, shareBps, active);
        emit PartnerSet(partnerId, payout, shareBps, active);
    }

    function setTreasury(address treasury_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setTreasury(treasury_);
    }

    function setPoolShare(uint16 poolShareBps_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setPoolShare(poolShareBps_);
    }

    function _setTreasury(address t) internal {
        if (t == address(0)) revert InvalidConfig();
        treasury = t;
        emit TreasurySet(t);
    }

    function _setPoolShare(uint16 bps) internal {
        if (bps > BPS) revert InvalidConfig();
        poolShareBps = bps;
        emit PoolShareSet(bps);
    }
}
