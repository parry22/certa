// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {Hello} from "../src/Hello.sol";

/// @notice Deploys Hello and records its address in deployments/<chainId>.json.
///         scripts/sync-deployments.mjs then copies addresses into the config package.
contract DeployHello is Script {
    function run() external returns (Hello hello) {
        vm.startBroadcast();
        hello = new Hello("Know the number.");
        vm.stopBroadcast();

        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        string memory json = vm.serializeAddress("deployment", "Hello", address(hello));
        vm.writeJson(json, path);
        console.log("Hello deployed at", address(hello), "on chain", block.chainid);
    }
}
