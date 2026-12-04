// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {DeployWindowLocks} from "./DeployWindowLocks.s.sol";
import {WindowLockManager, ILockManagerConfig} from "../src/WindowLockManager.sol";
import {WindowSettlement} from "../src/WindowSettlement.sol";
import {SandboxWindowLockManager} from "../src/sandbox/SandboxWindowLockManager.sol";

/// @notice Window locks for the developer sandbox (deployments/<chainId>-sandbox.json): as
///         DeployWindowLocks, with SandboxWindowLockManager (time travel) in place of
///         WindowLockManager. The deployer gets TIME_TRAVEL with its other roles;
///         SANDBOX_TIME_TRAVEL_ADDRESS (the hosted API's time-travel key), if set, gets it too,
///         and KEEPER_ADDRESS (the hosted keeper) gets KEEPER on WindowSettlement. Run
///         GrantSandboxRoles afterwards for the other service keys (it is idempotent and now
///         covers the window contracts as well).
/// Run (Arc testnet): sh ./scripts/deploy-testnet.sh script/DeploySandboxWindowLocks.s.sol
/// Run (local):       pnpm deploy:window:sandbox:local (in contracts/)
contract DeploySandboxWindowLocks is DeployWindowLocks {
    function _newWindowLockManager(address admin, ILockManagerConfig lm)
        internal
        override
        returns (WindowLockManager)
    {
        return new SandboxWindowLockManager(admin, lm);
    }

    function _wireExtra(WindowLockManager wlm, WindowSettlement, address ops) internal override {
        SandboxWindowLockManager s = SandboxWindowLockManager(address(wlm));
        s.grantRole(s.TIME_TRAVEL(), ops);
        address traveller = vm.envOr("SANDBOX_TIME_TRAVEL_ADDRESS", address(0));
        if (traveller != address(0)) s.grantRole(s.TIME_TRAVEL(), traveller);
    }

    function _deploymentName() internal view override returns (string memory) {
        return string.concat(vm.toString(block.chainid), "-sandbox");
    }
}
