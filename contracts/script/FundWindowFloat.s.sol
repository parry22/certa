// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";

interface IERC20Min {
    function approve(address, uint256) external returns (bool);
}

interface IWindowSettlement {
    function fundFloat(address token, uint256 amount) external;
    function floatAvailable(address token) external view returns (uint256);
}

/// Funds WindowSettlement's own float (it is separate from Settlement's) from the deployer,
/// who holds TREASURY on it. Testnet only. Tops up to the targets instead of sending again.
/// Needs DEPLOYER_PRIVATE_KEY and WINDOW_SETTLEMENT; optional WINDOW_EURC_FLOAT_MINOR (3 EURC)
/// and WINDOW_USDC_FLOAT_MINOR (3 USDC).
contract FundWindowFloat is Script {
    address constant USDC = 0x3600000000000000000000000000000000000000;
    address constant EURC = 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a;

    function run() external {
        require(block.chainid == 5042002, "Arc testnet only");
        IWindowSettlement ws = IWindowSettlement(vm.envAddress("WINDOW_SETTLEMENT"));
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        _topUp(ws, EURC, vm.envOr("WINDOW_EURC_FLOAT_MINOR", uint256(3e6)));
        _topUp(ws, USDC, vm.envOr("WINDOW_USDC_FLOAT_MINOR", uint256(3e6)));
        vm.stopBroadcast();
        console.log("WindowSettlement float EURC", ws.floatAvailable(EURC));
        console.log("WindowSettlement float USDC", ws.floatAvailable(USDC));
    }

    function _topUp(IWindowSettlement ws, address token, uint256 target) internal {
        uint256 have = ws.floatAvailable(token);
        if (have >= target) return;
        require(IERC20Min(token).approve(address(ws), target - have), "approve failed");
        ws.fundFloat(token, target - have);
    }
}
