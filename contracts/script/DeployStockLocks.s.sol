// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../src/CertaPool.sol";
import {CollateralEscrow} from "../src/CollateralEscrow.sol";
import {FeeRouter} from "../src/FeeRouter.sol";
import {RiskManager} from "../src/RiskManager.sol";
import {TestToken} from "../src/demo/TestToken.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {B20NavOracle} from "../src/stocks/B20NavOracle.sol";
import {StockLockManager} from "../src/stocks/StockLockManager.sol";
import {IAggregatorV3Rounds} from "../src/stocks/interfaces/IB20.sol";
import {MirroredNavFeed} from "../src/stocks/standins/MirroredNavFeed.sol";
import {StandInB20Registry} from "../src/stocks/standins/StandInB20Registry.sol";
import {StandInB20Token} from "../src/stocks/standins/StandInB20Token.sol";

/// @notice Certa Stock Locks (Base "Stocks Maxxing" Builder Quest, December 2026): cash-settled
///         price locks on US stocks, priced from the Chainlink "Base Tokenized Equities
///         (Coinbase B20)" NAV feeds, each lock an ERC-721. Base Sepolia or the local chain
///         only. Writes deployments/<chainId>.json (the sandbox script: <chainId>-sandbox.json).
/// @dev Base Sepolia has no B20 tokens, oracle registry or NAV feeds (checked 2026-12-04), so
///      this deploys stand-ins with the mainnet interfaces: StandInB20Token (8 decimals,
///      `multiplier()`), StandInB20Registry (`getOracleParams`) and MirroredNavFeed
///      (AggregatorV3, "Coinbase <SYM>"). The operator mirrors each Base mainnet feed's answer
///      and `updatedAt`, and each mainnet token's multiplier, into them. On Base mainnet the
///      oracle would point at the real registry and feeds instead, unchanged.
///      USDC is a test token (tUSDC, 6 decimals, public faucet), so the pool and the
///      settlement float can be seeded without a CAPTCHA faucet.
///      Env: DEPLOYER_PRIVATE_KEY (required on Base Sepolia), OPERATOR (optional address: the
///      demo's server key; gets PRICER, COMPLIANCE, KEEPER, FEEDER and, in the sandbox,
///      TIME_TRAVEL; default: the deployer), OPERATOR_GAS_WEI (optional, ETH sent to it),
///      LOCK_BASE_URI (optional ERC-721 metadata base; default: the demo app's /api/locks/).
contract DeployStockLocks is Script {
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant LOCAL = 31_337;
    uint256 internal constant ANVIL_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant ONE = 1e6;
    /// @dev The NAV feeds update 24/5 and freeze over weekends and holidays; four days
    ///      covers a long weekend. The pricing engine widens or pauses quotes meanwhile.
    uint64 internal constant MAX_STALENESS = 4 days;

    struct Stock {
        string symbol;
        /// @dev The Base mainnet B20 token and Chainlink NAV feed the stand-ins mirror
        ///      (api.coinbase.com/v1/tokenized-stocks/nav-feeds).
        address mainnetToken;
        address mainnetFeed;
    }

    struct Deployed {
        TestToken usdc;
        CertaPool pool;
        RiskManager risk;
        CollateralEscrow escrow;
        FeeRouter feeRouter;
        StandInB20Registry registry;
        B20NavOracle oracle;
        StockLockManager slm;
        StandInB20Token[] tokens;
        MirroredNavFeed[] feeds;
    }

    function stocks() public pure returns (Stock[] memory s) {
        s = new Stock[](7);
        s[0] = Stock(
            "AAPL",
            0xb200000000000000000000C2e324d24d7eEcd1fb,
            0x787f13dEa48Db0897CbCDD985de77809D837F988
        );
        s[1] = Stock(
            "TSLA",
            0xb2000000000000000000001e800a7f5189430cD0,
            0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4
        );
        s[2] = Stock(
            "NVDA",
            0xb20000000000000000000078ee7ce2fE4908108C,
            0x04689a41629776563E6822F76f2e57D148d28513
        );
        s[3] = Stock(
            "GOOGL",
            0xb2000000000000000000002D0BA3164cc74f58B7,
            0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2
        );
        s[4] = Stock(
            "META",
            0xb2000000000000000000008bC8786B856E61707C,
            0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D
        );
        s[5] = Stock(
            "AMZN",
            0xb200000000000000000000d9192b6B456483C2E8,
            0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295
        );
        s[6] = Stock(
            "MSFT",
            0xB200000000000000000000Ab99cFa739E253872B,
            0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c
        );
    }

    /// @notice keccak256("AAPL") etc.: the stock id used by the oracle, the lock manager and
    ///         the risk manager's per-stock net limit.
    function stockId(string memory symbol) public pure returns (bytes32) {
        return keccak256(bytes(symbol));
    }

    function run() external returns (Deployed memory d) {
        require(
            block.chainid == BASE_SEPOLIA || block.chainid == LOCAL,
            "DeployStockLocks: Base Sepolia or local only"
        );
        uint256 key = block.chainid == LOCAL
            ? vm.envOr("DEPLOYER_PRIVATE_KEY", ANVIL_KEY)
            : vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        address operator = vm.envOr("OPERATOR", deployer);
        uint256 operatorGas = vm.envOr("OPERATOR_GAS_WEI", uint256(0));

        vm.startBroadcast(key);
        d = _deploy(deployer);
        _wire(d, deployer, operator);
        _wireExtra(d, operator);
        _seed(d, deployer);
        if (operatorGas != 0 && operator != deployer) payable(operator).transfer(operatorGas);
        vm.stopBroadcast();

        _write(d, operator);
    }

    function _deploy(address admin) internal returns (Deployed memory d) {
        d.usdc = new TestToken(admin, "Certa Test USDC", "tUSDC", 10_000 * ONE, 1 days);
        IERC20 usdc = IERC20(address(d.usdc));
        d.pool = new CertaPool(usdc, admin, 7 days);
        d.risk = new RiskManager(
            admin,
            ICertaPool(address(d.pool)),
            RiskManager.Limits({
                maxPerLock: 25_000 * ONE,
                maxPerCustomer: 100_000 * ONE,
                // Per stock: long and short locks on the same ticker net against each other.
                maxNetPerPair: 250_000 * ONE,
                maxUtilisationBps: 6000
            })
        );
        d.escrow = new CollateralEscrow(usdc, admin);
        d.feeRouter = new FeeRouter(usdc, address(d.pool), admin, admin, 5000);
        d.registry = new StandInB20Registry(admin);
        d.oracle = new B20NavOracle(admin, d.registry);
        d.slm = _newLockManager(
            admin,
            d,
            StockLockManager.Params({
                minTenor: 1 days,
                maxTenor: 365 days,
                gracePeriod: 48 hours,
                // Stocks move more than EUR/USD: the deposit is 10–30% of the notional,
                // set by the quote from the stock's volatility, the tenor and the product.
                minDepositBps: 1000,
                maxDepositBps: 3000,
                reserveBps: 2000,
                maxFeeBps: 150,
                // A forward differs from the NAV by the cost of carry (about 4% at a year).
                maxQuoteDeviationBps: 800,
                // A collar's strikes stay within 40% of the NAV.
                maxCollarBandBps: 4000,
                // Partner markups through FeeRouter, up to 1% of the notional.
                maxMarkupBps: 100
            })
        );

        Stock[] memory s = stocks();
        d.tokens = new StandInB20Token[](s.length);
        d.feeds = new MirroredNavFeed[](s.length);
        for (uint256 i; i < s.length; ++i) {
            d.tokens[i] = new StandInB20Token(
                admin,
                string.concat(s[i].symbol, "c stand-in (Base Sepolia test, no shareholder rights)"),
                string.concat(s[i].symbol, "c"),
                s[i].mainnetToken,
                1e18
            );
            d.feeds[i] = new MirroredNavFeed(
                admin, string.concat("Coinbase ", s[i].symbol), s[i].mainnetFeed
            );
        }
    }

    /// @dev The sandbox script overrides this; this script only deploys the production one.
    function _newLockManager(address admin, Deployed memory d, StockLockManager.Params memory p)
        internal
        virtual
        returns (StockLockManager)
    {
        return new StockLockManager(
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

    function _wireExtra(Deployed memory d, address operator) internal virtual {}

    function _deploymentName() internal view virtual returns (string memory) {
        return vm.toString(block.chainid);
    }

    function _wire(Deployed memory d, address admin, address operator) internal {
        address slm = address(d.slm);
        d.pool.grantRole(Roles.OPERATOR, slm);
        d.pool.setRiskManager(IRiskManager(address(d.risk)));
        d.risk.grantRole(Roles.OPERATOR, slm);
        d.escrow.grantRole(Roles.OPERATOR, slm);
        d.feeRouter.grantRole(Roles.OPERATOR, slm);
        d.risk.grantRole(Roles.PAUSER, admin);
        d.risk.grantRole(Roles.RISK, admin);
        d.slm.grantRole(Roles.TREASURY, admin);
        // ERC-721 metadata for each lock, served by the demo app.
        d.slm
            .setBaseURI(
                vm.envOr("LOCK_BASE_URI", string("https://certa-stocks.vercel.app/api/locks/"))
            );

        address[2] memory ops = [admin, operator];
        Stock[] memory s = stocks();
        for (uint256 j; j < 2; ++j) {
            d.slm.grantRole(Roles.PRICER, ops[j]);
            d.slm.grantRole(Roles.COMPLIANCE, ops[j]);
            d.slm.grantRole(Roles.KEEPER, ops[j]);
            for (uint256 i; i < s.length; ++i) {
                d.feeds[i].grantRole(Roles.FEEDER, ops[j]);
                d.tokens[i].grantRole(Roles.FEEDER, ops[j]);
            }
        }
        for (uint256 i; i < s.length; ++i) {
            bytes32 id = stockId(s[i].symbol);
            d.oracle
                .setStock(
                    id,
                    address(d.tokens[i]),
                    IAggregatorV3Rounds(address(d.feeds[i])),
                    MAX_STALENESS
                );
            // No NAV is seeded: the demo's operator mirrors the mainnet feed before the first
            // quote, with mainnet's own update time.
            d.slm.setStock(id, true);
        }
    }

    /// @dev Pool capital and settlement float, in test USDC.
    function _seed(Deployed memory d, address admin) internal {
        d.usdc.mint(admin, 2_000_000 * ONE);
        d.usdc.approve(address(d.pool), 1_000_000 * ONE);
        d.pool.deposit(1_000_000 * ONE, admin);
        d.usdc.approve(address(d.slm), 1_000_000 * ONE);
        d.slm.fundFloat(1_000_000 * ONE);
    }

    function _write(Deployed memory d, address operator) internal {
        string memory k = "stocklocks";
        vm.serializeAddress(k, "TestUSDC", address(d.usdc));
        vm.serializeAddress(k, "CertaPool", address(d.pool));
        vm.serializeAddress(k, "RiskManager", address(d.risk));
        vm.serializeAddress(k, "CollateralEscrow", address(d.escrow));
        vm.serializeAddress(k, "FeeRouter", address(d.feeRouter));
        vm.serializeAddress(k, "B20Registry", address(d.registry));
        vm.serializeAddress(k, "B20NavOracle", address(d.oracle));
        vm.serializeAddress(k, "StockLockManager", address(d.slm));
        string memory json = vm.serializeAddress(k, "Operator", operator);
        Stock[] memory s = stocks();
        for (uint256 i; i < s.length; ++i) {
            vm.serializeAddress(k, string.concat("NavFeed_", s[i].symbol), address(d.feeds[i]));
            json = vm.serializeAddress(k, string.concat("B20_", s[i].symbol), address(d.tokens[i]));
        }
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", _deploymentName(), ".json");
        vm.writeJson(json, path);
        console.log("StockLockManager", address(d.slm));
        console.log("Written to", path);
    }
}
