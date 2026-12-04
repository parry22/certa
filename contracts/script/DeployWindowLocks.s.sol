// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {WindowLockManager, ILockManagerConfig} from "../src/WindowLockManager.sol";
import {WindowSettlement} from "../src/WindowSettlement.sol";
import {Settlement} from "../src/Settlement.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IWindowLockManager} from "../src/interfaces/IWindowLockManager.sol";
import {Roles} from "../src/libraries/Roles.sol";

/// @notice Adds window locks (2026-12-04) to an existing deployment without changing any of
///         its contracts: deploys WindowLockManager (reading KYB, pairs, bounds and the PRICER
///         key from the deployment's LockManager) and WindowSettlement (same grace as
///         Settlement), grants the roles they need, and adds both addresses to
///         deployments/<name>.json, keeping every other entry.
///
///         Roles granted (the deployer must hold ADMIN on CertaPool, RiskManager,
///         CollateralEscrow and FeeRouter):
///           CertaPool.OPERATOR, RiskManager.OPERATOR, FeeRouter.OPERATOR → WindowLockManager
///           CollateralEscrow.OPERATOR → WindowLockManager and WindowSettlement
///           WindowLockManager.OPERATOR → WindowSettlement
///           WindowSettlement.KEEPER and .TREASURY → the deployer (and KEEPER_ADDRESS if set)
///
///         Testnet and local only. Env: DEPLOYER_PRIVATE_KEY (required except on 31337).
/// Run: arc-forge script script/DeployWindowLocks.s.sol --rpc-url <local|arc_testnet> \
///        --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
contract DeployWindowLocks is Script {
    uint256 internal constant ANVIL_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    struct Existing {
        address lockManager;
        address settlement;
        address pool;
        address risk;
        address escrow;
        address feeRouter;
    }

    function run() external returns (WindowLockManager wlm, WindowSettlement ws) {
        require(
            block.chainid == 5042002 || block.chainid == 31337,
            "DeployWindowLocks: testnet or local only"
        );
        uint256 key = block.chainid == 31337
            ? vm.envOr("DEPLOYER_PRIVATE_KEY", ANVIL_KEY)
            : vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        string memory path = _path();
        Existing memory e = _read(vm.readFile(path));

        vm.startBroadcast(key);
        wlm = _newWindowLockManager(deployer, ILockManagerConfig(e.lockManager));
        ws = new WindowSettlement(
            deployer,
            IWindowLockManager(address(wlm)),
            ICollateralEscrow(e.escrow),
            e.pool,
            Settlement(e.settlement).gracePeriod()
        );
        _grant(e.pool, Roles.OPERATOR, address(wlm));
        _grant(e.risk, Roles.OPERATOR, address(wlm));
        _grant(e.feeRouter, Roles.OPERATOR, address(wlm));
        _grant(e.escrow, Roles.OPERATOR, address(wlm));
        _grant(e.escrow, Roles.OPERATOR, address(ws));
        wlm.grantRole(Roles.OPERATOR, address(ws));
        ws.grantRole(Roles.KEEPER, deployer);
        ws.grantRole(Roles.TREASURY, deployer);
        address keeper = vm.envOr("KEEPER_ADDRESS", address(0));
        if (keeper != address(0)) ws.grantRole(Roles.KEEPER, keeper);
        _wireExtra(wlm, ws, deployer);
        vm.stopBroadcast();

        _write(path, wlm, ws);
    }

    /// @dev The sandbox script (DeploySandboxWindowLocks.s.sol) overrides this; this script
    ///      never deploys anything but the production WindowLockManager.
    function _newWindowLockManager(address admin, ILockManagerConfig lm)
        internal
        virtual
        returns (WindowLockManager)
    {
        return new WindowLockManager(admin, lm);
    }

    /// @dev Roles a derived deployment adds.
    function _wireExtra(WindowLockManager wlm, WindowSettlement ws, address ops) internal virtual {}

    /// @dev deployments/<name>.json: the chain id for the main deployment.
    function _deploymentName() internal view virtual returns (string memory) {
        return vm.toString(block.chainid);
    }

    function _path() internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/deployments/", _deploymentName(), ".json");
    }

    function _read(string memory json) internal pure returns (Existing memory e) {
        e.lockManager = vm.parseJsonAddress(json, ".LockManager");
        e.settlement = vm.parseJsonAddress(json, ".Settlement");
        e.pool = vm.parseJsonAddress(json, ".CertaPool");
        e.risk = vm.parseJsonAddress(json, ".RiskManager");
        e.escrow = vm.parseJsonAddress(json, ".CollateralEscrow");
        e.feeRouter = vm.parseJsonAddress(json, ".FeeRouter");
    }

    function _grant(address target, bytes32 role, address to) internal {
        if (!IAccessControl(target).hasRole(role, to)) IAccessControl(target).grantRole(role, to);
    }

    function _write(string memory path, WindowLockManager wlm, WindowSettlement ws) internal {
        string memory k = "certa-window";
        vm.serializeJson(k, vm.readFile(path));
        vm.serializeAddress(k, "WindowLockManager", address(wlm));
        string memory json = vm.serializeAddress(k, "WindowSettlement", address(ws));
        vm.writeJson(json, path);
        console.log("WindowLockManager", address(wlm));
        console.log("WindowSettlement", address(ws));
    }
}
