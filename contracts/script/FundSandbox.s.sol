// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

/// Funds the hosted sandbox from the deployer, after GrantSandboxRoles: test USDC for gas to
/// each service key (on Arc, USDC is the gas token), test USDC and EURC to the faucet wallet,
/// and a first deposit into the sandbox CertaPool so locks have capital behind them. Testnet
/// only. Tops up to the target instead of sending again, so running it twice costs nothing.
/// Needs DEPLOYER_PRIVATE_KEY, the *_ADDRESS values from the git-ignored .env.sandbox, and
/// optionally GAS_USDC_MINOR (default 2 USDC), FAUCET_USDC_MINOR (30), FAUCET_EURC_MINOR (20)
/// and POOL_SEED_USDC_MINOR (40).
/// Run: arc-forge script script/FundSandbox.s.sol --rpc-url arc_testnet \
///        --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
contract FundSandbox is Script {
    IERC20 constant USDC = IERC20(0x3600000000000000000000000000000000000000);
    IERC20 constant EURC = IERC20(0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a);

    function run() external {
        require(block.chainid == 5042002, "Arc testnet only");
        string memory json = vm.readFile(
            string.concat(
                vm.projectRoot(), "/deployments/", vm.toString(block.chainid), "-sandbox.json"
            )
        );
        IERC4626 pool = IERC4626(vm.parseJsonAddress(json, ".CertaPool"));
        uint256 gas = vm.envOr("GAS_USDC_MINOR", uint256(2e6));

        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        vm.startBroadcast(pk);
        _topUp(USDC, vm.envAddress("PRICER_ADDRESS"), 0, "PRICER (signs off-chain: no gas)");
        _topUp(USDC, vm.envAddress("KEEPER_ADDRESS"), gas, "KEEPER");
        _topUp(USDC, vm.envAddress("COMPLIANCE_ADDRESS"), gas, "COMPLIANCE");
        _topUp(USDC, vm.envAddress("FEEDER_ADDRESS"), gas, "FEEDER");
        _topUp(USDC, vm.envAddress("SANDBOX_TIME_TRAVEL_ADDRESS"), gas, "TIME_TRAVEL");
        _topUp(USDC, vm.envAddress("RISK_ADDRESS"), gas, "RISK");
        _topUp(USDC, vm.envAddress("SANDBOX_PARTNER_ADMIN_ADDRESS"), gas, "PARTNER_ADMIN");
        address faucet = vm.envAddress("FAUCET_ADDRESS");
        _topUp(USDC, faucet, vm.envOr("FAUCET_USDC_MINOR", uint256(30e6)), "FAUCET USDC");
        _topUp(EURC, faucet, vm.envOr("FAUCET_EURC_MINOR", uint256(20e6)), "FAUCET EURC");

        uint256 seed = vm.envOr("POOL_SEED_USDC_MINOR", uint256(40e6));
        uint256 held = pool.convertToAssets(pool.balanceOf(deployer));
        if (held < seed) {
            uint256 add = seed - held;
            require(USDC.approve(address(pool), add), "approve failed");
            pool.deposit(add, deployer);
        }
        vm.stopBroadcast();
        console.log("pool totalAssets", pool.totalAssets());
    }

    function _topUp(IERC20 token, address to, uint256 target, string memory name) internal {
        require(to != address(0), string.concat(name, " address is not set"));
        uint256 have = token.balanceOf(to);
        if (have < target) require(token.transfer(to, target - have), "transfer failed");
        console.log(name, to, token.balanceOf(to));
    }
}
