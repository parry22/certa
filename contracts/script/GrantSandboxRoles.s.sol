// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Roles} from "../src/libraries/Roles.sol";

/// The time-travel role, read from the sandbox lock manager itself (a main LockManager has no
/// such function, so this reverts there). An interface, so that only the sandbox deploy script
/// names the sandbox contract (check-sandbox-isolation.sh).
interface ITimeTravelRole {
    function TIME_TRAVEL() external view returns (bytes32);
}

/// Gives the hosted sandbox's service keys their roles on the sandbox deployment
/// (deployments/<chainId>-sandbox.json): one key per job, so the deployer key never sits on the
/// VPS. Reads the sandbox file only, never the main one. Testnet gas only; granting twice is a
/// no-op. The deployer keeps ADMIN and its own operational roles.
/// Needs DEPLOYER_PRIVATE_KEY (the sandbox's admin) and the addresses PRICER_ADDRESS,
/// KEEPER_ADDRESS, COMPLIANCE_ADDRESS, FEEDER_ADDRESS, SANDBOX_TIME_TRAVEL_ADDRESS and
/// RISK_ADDRESS (see the git-ignored .env.sandbox).
/// Run: arc-forge script script/GrantSandboxRoles.s.sol --rpc-url arc_testnet \
///        --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
contract GrantSandboxRoles is Script {
    function run() external {
        string memory json = vm.readFile(
            string.concat(
                vm.projectRoot(), "/deployments/", vm.toString(block.chainid), "-sandbox.json"
            )
        );
        address lm = vm.parseJsonAddress(json, ".LockManager");
        address settlement = vm.parseJsonAddress(json, ".Settlement");
        address risk = vm.parseJsonAddress(json, ".RiskManager");
        address feedA = vm.parseJsonAddress(json, ".PriceFeedPrimary");
        address feedB = vm.parseJsonAddress(json, ".PriceFeedSecondary");

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        _grant(lm, Roles.PRICER, vm.envAddress("PRICER_ADDRESS"), "PRICER");
        _grant(lm, Roles.COMPLIANCE, vm.envAddress("COMPLIANCE_ADDRESS"), "COMPLIANCE");
        _grant(
            lm,
            ITimeTravelRole(lm).TIME_TRAVEL(),
            vm.envAddress("SANDBOX_TIME_TRAVEL_ADDRESS"),
            "TIME_TRAVEL"
        );
        _grant(settlement, Roles.KEEPER, vm.envAddress("KEEPER_ADDRESS"), "KEEPER");
        _grant(risk, Roles.RISK, vm.envAddress("RISK_ADDRESS"), "RISK");
        address feeder = vm.envAddress("FEEDER_ADDRESS");
        _grant(feedA, Roles.FEEDER, feeder, "FEEDER (primary feed)");
        _grant(feedB, Roles.FEEDER, feeder, "FEEDER (secondary feed)");
        // Window locks (DeploySandboxWindowLocks), once deployed: time travel and settlement.
        // PRICER and COMPLIANCE are read from LockManager, so nothing else is needed.
        if (vm.keyExistsJson(json, ".WindowLockManager")) {
            address wlm = vm.parseJsonAddress(json, ".WindowLockManager");
            address ws = vm.parseJsonAddress(json, ".WindowSettlement");
            _grant(
                wlm,
                ITimeTravelRole(wlm).TIME_TRAVEL(),
                vm.envAddress("SANDBOX_TIME_TRAVEL_ADDRESS"),
                "TIME_TRAVEL (window locks)"
            );
            _grant(ws, Roles.KEEPER, vm.envAddress("KEEPER_ADDRESS"), "KEEPER (window locks)");
        }
        vm.stopBroadcast();
    }

    function _grant(address target, bytes32 role, address to, string memory name) internal {
        require(to != address(0), string.concat(name, " address is not set"));
        if (!IAccessControl(target).hasRole(role, to)) {
            IAccessControl(target).grantRole(role, to);
        }
        console.log(name, to);
    }
}
