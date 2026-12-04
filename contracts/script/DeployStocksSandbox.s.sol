// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {DeployStocks} from "./DeployStocks.s.sol";
import {LockManager} from "../src/LockManager.sol";
import {SandboxLockManager} from "../src/sandbox/SandboxLockManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IOracleAdapter} from "../src/interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";

/// @notice The Stock Locks demo on Base Sepolia: DeployStocks with SandboxLockManager (time
///         travel) in place of LockManager, written to deployments/<chainId>-sandbox.json.
///         The demo's operator key gets TIME_TRAVEL, so a lock can reach maturity on camera.
contract DeployStocksSandbox is DeployStocks {
    function _newLockManager(address admin, Deployed memory d, LockManager.Params memory p)
        internal
        override
        returns (LockManager)
    {
        return new SandboxLockManager(
            admin,
            IERC20(address(d.usdc)),
            ICollateralEscrow(address(d.escrow)),
            ICertaPool(address(d.pool)),
            IRiskManager(address(d.risk)),
            IOracleAdapter(address(d.oracle)),
            IFeeRouter(address(d.feeRouter)),
            p
        );
    }

    function _wireExtra(Deployed memory d, address operator) internal override {
        SandboxLockManager lm = SandboxLockManager(address(d.lm));
        lm.grantRole(lm.TIME_TRAVEL(), operator);
    }

    function _deploymentName() internal view override returns (string memory) {
        return string.concat(vm.toString(block.chainid), "-sandbox");
    }
}
