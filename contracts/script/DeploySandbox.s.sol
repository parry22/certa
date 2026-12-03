// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {DeployCerta} from "./DeployCerta.s.sol";
import {LockManager} from "../src/LockManager.sol";
import {SandboxLockManager} from "../src/sandbox/SandboxLockManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IOracleAdapter} from "../src/interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";

/// @notice The developer sandbox (Phase 5, decision X7): a whole second Certa system on Arc
///         testnet or the local chain, with SandboxLockManager (time travel) in place of
///         LockManager. Written to deployments/<chainId>-sandbox.json; the main deployment
///         and its file are untouched. The deployer gets TIME_TRAVEL with the other roles.
///         SANDBOX_PARTNER_ADMIN (optional address) gets FeeRouter's admin role on this sandbox
///         deployment only, so the hosted API can activate partner payout addresses (markups)
///         itself. Never granted on the main deployment.
contract DeploySandbox is DeployCerta {
    function _newLockManager(address admin, Deployed memory d, LockManager.Params memory p)
        internal
        override
        returns (LockManager)
    {
        return new SandboxLockManager(
            admin,
            IERC20(USDC),
            ICollateralEscrow(address(d.escrow)),
            ICertaPool(address(d.pool)),
            IRiskManager(address(d.risk)),
            IOracleAdapter(address(d.oracle)),
            IFeeRouter(address(d.feeRouter)),
            p
        );
    }

    function _wireExtra(Deployed memory d, address ops) internal override {
        SandboxLockManager lm = SandboxLockManager(address(d.lm));
        lm.grantRole(lm.TIME_TRAVEL(), ops);
        address partnerAdmin = vm.envOr("SANDBOX_PARTNER_ADMIN", address(0));
        if (partnerAdmin != address(0)) {
            d.feeRouter.grantRole(d.feeRouter.DEFAULT_ADMIN_ROLE(), partnerAdmin);
        }
    }

    function _deploymentName() internal view override returns (string memory) {
        return string.concat(vm.toString(block.chainid), "-sandbox");
    }
}
