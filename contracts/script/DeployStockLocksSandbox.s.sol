// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DeployStockLocks} from "./DeployStockLocks.s.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";
import {SandboxStockLockManager} from "../src/sandbox/SandboxStockLockManager.sol";
import {StockLockManager} from "../src/stocks/StockLockManager.sol";

/// @notice The Stock Locks demo on Base Sepolia: DeployStockLocks with SandboxStockLockManager
///         (time travel) in place of StockLockManager, written to
///         deployments/<chainId>-sandbox.json. The demo's operator key gets TIME_TRAVEL, so a
///         lock can reach maturity on camera.
contract DeployStockLocksSandbox is DeployStockLocks {
    function _newLockManager(address admin, Deployed memory d, StockLockManager.Params memory p)
        internal
        override
        returns (StockLockManager)
    {
        return new SandboxStockLockManager(
            admin,
            IERC20(address(d.usdc)),
            ICollateralEscrow(address(d.escrow)),
            ICertaPool(address(d.pool)),
            IRiskManager(address(d.risk)),
            d.oracle,
            IFeeRouter(address(d.feeRouter)),
            p
        );
    }

    function _wireExtra(Deployed memory d, address operator) internal override {
        SandboxStockLockManager slm = SandboxStockLockManager(address(d.slm));
        slm.grantRole(slm.TIME_TRAVEL(), operator);
    }

    function _deploymentName() internal view override returns (string memory) {
        return string.concat(vm.toString(block.chainid), "-sandbox");
    }
}
