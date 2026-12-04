// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

/// Settlement's float, as FundSandbox tops it up (Settlement.sol and PullPayer.sol).
interface ISettlementFloat {
    function fundFloat(IERC20 token, uint256 amount) external;
    function floatAvailable(address token) external view returns (uint256);
    function totalClaimable(address token) external view returns (uint256);
}

/// Funds the hosted sandbox from the deployer, after GrantSandboxRoles: test USDC for gas to
/// each service key (on Arc, USDC is the gas token), test USDC and EURC to the faucet wallet,
/// a first deposit into the sandbox CertaPool so locks have capital behind them, and the
/// Settlement float that pays locks at maturity. Testnet only. Tops up to the target instead
/// of sending again, so running it twice costs nothing.
/// Needs DEPLOYER_PRIVATE_KEY, the *_ADDRESS values from the git-ignored .env.sandbox, and
/// optionally GAS_USDC_MINOR (default 2 USDC), FAUCET_USDC_MINOR (30), FAUCET_EURC_MINOR (20),
/// POOL_SEED_USDC_MINOR (40), SETTLEMENT_EURC_FLOAT_MINOR (10) and SETTLEMENT_USDC_FLOAT_MINOR
/// (0: the USDC that sell_base customers deliver refills it).
///
/// The float: Settlement pays each payout from what it holds beyond what it already owes
/// (`floatAvailable` = balance - totalClaimable). A payout the float cannot cover is still
/// settled but recorded as owed (PayoutOwed), and only its receiver can collect it, with
/// `Settlement.claim(token)`, once the balance covers it. So the top-up brings `floatAvailable`
/// to the target: it adds what is owed first, then the target on top. Owed payouts to managed
/// sandbox wallets are then claimed by the keeper's payouts job; a receiver with its own wallet
/// calls claim.
/// Run: arc-forge script script/FundSandbox.s.sol --rpc-url arc_testnet \
///        --broadcast --with-gas-price 40gwei --priority-gas-price 1gwei
contract FundSandbox is Script {
    IERC20 constant USDC = IERC20(0x3600000000000000000000000000000000000000);
    IERC20 constant EURC = IERC20(0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a);

    /// @notice What to add so the float's available part (held minus owed) reaches `target`.
    function floatTopUp(uint256 held, uint256 owed, uint256 target) public pure returns (uint256) {
        uint256 available = held > owed ? held - owed : 0;
        uint256 shortfall = owed > held ? owed - held : 0;
        return available >= target ? 0 : target - available + shortfall;
    }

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

        ISettlementFloat settlement = ISettlementFloat(vm.parseJsonAddress(json, ".Settlement"));
        _fundFloat(settlement, EURC, vm.envOr("SETTLEMENT_EURC_FLOAT_MINOR", uint256(10e6)), "EURC");
        _fundFloat(settlement, USDC, vm.envOr("SETTLEMENT_USDC_FLOAT_MINOR", uint256(0)), "USDC");
        vm.stopBroadcast();
        console.log("pool totalAssets", pool.totalAssets());
    }

    function _fundFloat(
        ISettlementFloat settlement,
        IERC20 token,
        uint256 target,
        string memory name
    ) internal {
        uint256 add = floatTopUp(
            token.balanceOf(address(settlement)), settlement.totalClaimable(address(token)), target
        );
        if (add > 0) {
            require(token.approve(address(settlement), add), "approve failed");
            settlement.fundFloat(token, add);
        }
        console.log(
            string.concat("Settlement float ", name, " available"),
            settlement.floatAvailable(address(token))
        );
    }

    function _topUp(IERC20 token, address to, uint256 target, string memory name) internal {
        require(to != address(0), string.concat(name, " address is not set"));
        uint256 have = token.balanceOf(to);
        if (have < target) require(token.transfer(to, target - have), "transfer failed");
        console.log(name, to, token.balanceOf(to));
    }
}
