// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {WindowLockManager, ILockManagerConfig} from "../../src/WindowLockManager.sol";
import {WindowSettlement} from "../../src/WindowSettlement.sol";
import {ICollateralEscrow} from "../../src/interfaces/ICollateralEscrow.sol";
import {IWindowLockManager} from "../../src/interfaces/IWindowLockManager.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {Lock, Side} from "../../src/libraries/Types.sol";
import {Window, WindowQuote} from "../../src/libraries/WindowTypes.sol";

/// @notice The Certa system of Base plus WindowLockManager and WindowSettlement, wired as
///         script/DeployWindowLocks.s.sol wires them.
abstract contract WindowBase is Base {
    WindowLockManager internal wlm;
    WindowSettlement internal ws;

    function setUp() public virtual override {
        super.setUp();
        wlm = _newWindowLockManager();
        ws = new WindowSettlement(
            admin,
            IWindowLockManager(address(wlm)),
            ICollateralEscrow(address(escrow)),
            address(pool),
            GRACE
        );
        vm.startPrank(admin);
        pool.grantRole(Roles.OPERATOR, address(wlm));
        risk.grantRole(Roles.OPERATOR, address(wlm));
        escrow.grantRole(Roles.OPERATOR, address(wlm));
        escrow.grantRole(Roles.OPERATOR, address(ws));
        feeRouter.grantRole(Roles.OPERATOR, address(wlm));
        wlm.grantRole(Roles.OPERATOR, address(ws));
        ws.grantRole(Roles.KEEPER, keeper);
        ws.grantRole(Roles.TREASURY, treasury);
        vm.stopPrank();

        eurc.approve(address(ws), type(uint256).max);
        usdc.approve(address(ws), type(uint256).max);
        ws.fundFloat(IERC20(address(eurc)), 2_000_000 * USDC);
        ws.fundFloat(IERC20(address(usdc)), 2_000_000 * USDC);
        for (uint256 i; i < 2; ++i) {
            address c = i == 0 ? alice : bob;
            _mintAndApprove(c, address(wlm), 0, 0);
            _mintAndApprove(c, address(ws), 1_000_000 * USDC, 1_000_000 * USDC);
        }
    }

    /// @dev Overridden by the sandbox tests to deploy SandboxWindowLockManager instead.
    function _newWindowLockManager() internal virtual returns (WindowLockManager) {
        return new WindowLockManager(admin, ILockManagerConfig(address(lm)));
    }

    /// @notice A window quote at RATE: the window opens `startIn` from now and closes at
    ///         maturity, `tenor` from now. Amounts as Base._quote.
    function _wquote(
        address customer,
        Side side,
        uint256 usdcNotional,
        uint64 startIn,
        uint64 tenor
    ) internal returns (WindowQuote memory q) {
        return _wquoteAt(customer, side, usdcNotional, startIn, tenor, RATE);
    }

    function _wquoteAt(
        address customer,
        Side side,
        uint256 usdcNotional,
        uint64 startIn,
        uint64 tenor,
        uint256 rate
    ) internal returns (WindowQuote memory q) {
        uint256 quoteAmt = (usdcNotional * rate) / WAD;
        q = WindowQuote({
            customer: customer,
            receiver: customer,
            pairId: PAIR,
            side: side,
            deliverAmount: side == Side.SELL_BASE ? usdcNotional : quoteAmt,
            receiveAmount: side == Side.SELL_BASE ? quoteAmt : usdcNotional,
            rate: rate,
            fee: (usdcNotional * 30) / 10_000,
            partnerMarkup: 0,
            deposit: (usdcNotional * 500 + 9_999) / 10_000,
            windowStart: uint64(block.timestamp) + startIn,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 30,
            nonce: nonce++,
            partnerId: bytes32(0)
        });
    }

    function _wsign(WindowQuote memory q) internal view returns (bytes memory) {
        return _signDigest(pricerKey, wlm.hashQuote(q));
    }

    function _wcreate(WindowQuote memory q) internal returns (uint256 id) {
        bytes memory sig = _wsign(q);
        vm.prank(q.customer);
        id = wlm.createLock(q, sig);
    }

    function _draw(address who, uint256 id, uint256 usdcAmount) internal {
        vm.prank(who);
        ws.drawdown(id, usdcAmount);
    }

    function _wlock(uint256 id) internal view returns (Lock memory) {
        return wlm.getLock(id);
    }

    function _window(uint256 id) internal view returns (Window memory) {
        return wlm.getWindow(id);
    }
}
