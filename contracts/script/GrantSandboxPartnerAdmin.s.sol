// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FeeRouter} from "../src/FeeRouter.sol";

/// Gives the hosted sandbox API's partner key FeeRouter's admin role on an existing sandbox
/// deployment (deployments/<chainId>-sandbox.json), so POST /v1/sandbox/partner/activate works
/// there and markups need no manual step. Testnet gas only. Reads the sandbox file, never the
/// main one, so the main deployment's FeeRouter is never touched.
/// Needs DEPLOYER_PRIVATE_KEY (the sandbox's admin) and SANDBOX_PARTNER_ADMIN (the address of
/// SANDBOX_PARTNER_ADMIN_PRIVATE_KEY).
/// Run: arc-forge script script/GrantSandboxPartnerAdmin.s.sol --rpc-url arc_testnet \
///        --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
contract GrantSandboxPartnerAdmin is Script {
    function run() external {
        string memory path = string.concat(
            vm.projectRoot(), "/deployments/", vm.toString(block.chainid), "-sandbox.json"
        );
        FeeRouter feeRouter = FeeRouter(vm.parseJsonAddress(vm.readFile(path), ".FeeRouter"));
        address partnerAdmin = vm.envAddress("SANDBOX_PARTNER_ADMIN");
        require(partnerAdmin != address(0), "SANDBOX_PARTNER_ADMIN is not set");

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        feeRouter.grantRole(feeRouter.DEFAULT_ADMIN_ROLE(), partnerAdmin);
        vm.stopBroadcast();

        console.log("FeeRouter (sandbox)", address(feeRouter));
        console.log("admin granted to", partnerAdmin);
    }
}
