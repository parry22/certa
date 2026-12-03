// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {RiskManager} from "../src/RiskManager.sol";

/// Sets the deployed RiskManager's limits to the values in packages/config (risk limits).
/// Per-lock max raised from $50K to $100K on 2026-12-03 (owner decision); the others are
/// unchanged. Needs the ADMIN key: DEPLOYER_PRIVATE_KEY (testnet-only key).
/// Run: arc-forge script script/SetLimits.s.sol --rpc-url arc_testnet --broadcast \
///        --with-gas-price 40gwei --priority-gas-price 1gwei
contract SetLimits is Script {
    function run() external {
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        RiskManager risk = RiskManager(vm.parseJsonAddress(vm.readFile(path), ".RiskManager"));

        RiskManager.Limits memory next = RiskManager.Limits({
            maxPerLock: vm.envOr("MAX_PER_LOCK", uint256(100_000e6)),
            maxPerCustomer: vm.envOr("MAX_PER_CUSTOMER", uint256(250_000e6)),
            maxNetPerPair: vm.envOr("MAX_NET_PER_PAIR", uint256(1_000_000e6)),
            maxUtilisationBps: uint16(vm.envOr("MAX_UTILISATION_BPS", uint256(6000)))
        });

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        risk.setLimits(next);
        vm.stopBroadcast();

        console.log("RiskManager", address(risk));
        console.log("maxPerLock", next.maxPerLock);
    }
}
