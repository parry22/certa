// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../src/CertaPool.sol";
import {CollateralEscrow} from "../src/CollateralEscrow.sol";
import {FeeRouter} from "../src/FeeRouter.sol";
import {LockManager} from "../src/LockManager.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";
import {RiskManager} from "../src/RiskManager.sol";
import {Settlement} from "../src/Settlement.sol";
import {TestToken} from "../src/demo/TestToken.sol";
import {PythPriceFeed} from "../src/oracles/PythPriceFeed.sol";
import {IAggregatorV3} from "../src/interfaces/IAggregatorV3.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {ILockManager} from "../src/interfaces/ILockManager.sol";
import {IOracleAdapter} from "../src/interfaces/IOracleAdapter.sol";
import {IPyth} from "../src/interfaces/IPyth.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {MockPyth} from "../test/mocks/MockPyth.sol";

/// @notice Certa Stock Locks (Base "Stocks Maxxing" Builder Quest, December 2026): the same
///         LockManager, CertaPool, CollateralEscrow and Settlement as the FX product, for
///         USDC against tokenized stocks, priced from Pyth equity feeds. Base Sepolia or the
///         local chain only. Writes deployments/<chainId>.json (DeployStocksSandbox:
///         <chainId>-sandbox.json).
/// @dev Testnet stand-ins, said plainly in the demo and README:
///      - USDC is a test token (tUSDC) with a public faucet, so the demo never depends on a
///        CAPTCHA faucet; LockManager takes any 6-decimal USDC at deploy.
///      - tAAPL, tTSLA and tNVDA are test tokens standing in for tokenized stocks (none exists
///        on Base Sepolia). They carry no shareholder rights.
///      Prices are real: each pair reads two Pyth sources for the same stock's 24/7 USD price
///      (spot and EMA, which must agree within 3%), each checked for staleness (10 minutes)
///      and confidence (1% of the price). On the local chain a MockPyth stands in.
///      Env: DEPLOYER_PRIVATE_KEY (required on Base Sepolia), OPERATOR (optional address:
///      the demo's server key; gets PRICER, COMPLIANCE, KEEPER and, in the sandbox,
///      TIME_TRAVEL; default: the deployer), OPERATOR_GAS_WEI (optional, ETH sent to it).
contract DeployStocks is Script {
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant LOCAL = 31_337;
    /// @dev Pyth's contract on Base Sepolia (docs.pyth.network, contract addresses).
    address internal constant PYTH_BASE_SEPOLIA = 0xA2aa501b19aff244D90cc15a4Cf739D2725B5729;
    uint256 internal constant ANVIL_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant ONE = 1e6;

    /// @dev On-chain backstops. The quote route refreshes Pyth before every quote; ten
    ///      minutes covers a quote's two-minute expiry with room for a slow wallet.
    uint32 internal constant MAX_STALENESS = 10 minutes;
    uint16 internal constant MAX_CONF_BPS = 100;
    uint16 internal constant MAX_SPOT_EMA_DEVIATION_BPS = 300;

    struct Stock {
        string symbol;
        string name;
        /// @dev Pyth "Equity.Index.<X>/USD": the stock's USD price, published 24/7.
        bytes32 pythId;
        /// @dev Indicative price for the local MockPyth only (5 decimals, as Pyth publishes).
        int64 localPriceE5;
    }

    struct Deployed {
        IPyth pyth;
        TestToken usdc;
        CertaPool pool;
        RiskManager risk;
        OracleAdapter oracle;
        CollateralEscrow escrow;
        FeeRouter feeRouter;
        LockManager lm;
        Settlement settlement;
        TestToken[] stocks;
        PythPriceFeed[] spotFeeds;
        PythPriceFeed[] emaFeeds;
    }

    function stocks() public pure returns (Stock[] memory s) {
        s = new Stock[](3);
        s[0] = Stock(
            "AAPL",
            "Apple",
            0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36,
            31_249_009
        );
        s[1] = Stock(
            "TSLA",
            "Tesla",
            0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0,
            34_345_534
        );
        s[2] = Stock(
            "NVDA",
            "NVIDIA",
            0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852,
            21_033_500
        );
    }

    /// @notice keccak256("USDC/tAAPL") etc.: the LockManager pair id for a stock.
    function pairId(string memory symbol) public pure returns (bytes32) {
        return keccak256(bytes(string.concat("USDC/t", symbol)));
    }

    function run() external returns (Deployed memory d) {
        require(
            block.chainid == BASE_SEPOLIA || block.chainid == LOCAL,
            "DeployStocks: Base Sepolia or local only"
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
        d.pyth = block.chainid == LOCAL ? IPyth(address(new MockPyth())) : IPyth(PYTH_BASE_SEPOLIA);
        d.usdc = new TestToken(admin, "Certa Test USDC", "tUSDC", 10_000 * ONE, 1 days);
        IERC20 usdc = IERC20(address(d.usdc));
        d.pool = new CertaPool(usdc, admin, 7 days);
        d.risk = new RiskManager(
            admin,
            ICertaPool(address(d.pool)),
            RiskManager.Limits({
                maxPerLock: 10_000 * ONE,
                maxPerCustomer: 50_000 * ONE,
                maxNetPerPair: 500_000 * ONE,
                maxUtilisationBps: 6000
            })
        );
        d.oracle = new OracleAdapter(admin);
        d.escrow = new CollateralEscrow(usdc, admin);
        d.feeRouter = new FeeRouter(usdc, address(d.pool), admin, admin, 5000);
        d.lm = _newLockManager(
            admin,
            d,
            LockManager.Params({
                minTenor: 1 days,
                maxTenor: 365 days,
                // Stocks move more than EUR/USD: the deposit is 10–30% of the notional,
                // set by the quote from the stock's volatility and the tenor.
                minDepositBps: 1000,
                maxDepositBps: 3000,
                reserveBps: 2000,
                maxFeeBps: 100,
                // A forward differs from spot by the cost of carry (up to ~5% at one year).
                maxQuoteDeviationBps: 800,
                maxMarkupBps: 0
            })
        );
        d.settlement = new Settlement(
            admin,
            ILockManager(address(d.lm)),
            ICollateralEscrow(address(d.escrow)),
            address(d.pool),
            48 hours
        );

        Stock[] memory s = stocks();
        d.stocks = new TestToken[](s.length);
        d.spotFeeds = new PythPriceFeed[](s.length);
        d.emaFeeds = new PythPriceFeed[](s.length);
        for (uint256 i; i < s.length; ++i) {
            d.stocks[i] = new TestToken(
                admin,
                string.concat("Certa Test ", s[i].symbol, " (no shareholder rights)"),
                string.concat("t", s[i].symbol),
                10 * ONE,
                1 days
            );
            d.spotFeeds[i] = new PythPriceFeed(
                d.pyth,
                s[i].pythId,
                false,
                MAX_CONF_BPS,
                string.concat("Pyth ", s[i].symbol, "/USD 24/7 spot")
            );
            d.emaFeeds[i] = new PythPriceFeed(
                d.pyth,
                s[i].pythId,
                true,
                MAX_CONF_BPS,
                string.concat("Pyth ", s[i].symbol, "/USD 24/7 EMA")
            );
        }
    }

    /// @dev DeployStocksSandbox overrides this; this script only deploys the production one.
    function _newLockManager(address admin, Deployed memory d, LockManager.Params memory p)
        internal
        virtual
        returns (LockManager)
    {
        return new LockManager(
            admin,
            IERC20(address(d.usdc)),
            ICollateralEscrow(address(d.escrow)),
            ICertaPool(address(d.pool)),
            IRiskManager(address(d.risk)),
            IOracleAdapter(address(d.oracle)),
            IFeeRouter(address(d.feeRouter)),
            p
        );
    }

    function _wireExtra(Deployed memory d, address operator) internal virtual {}

    function _deploymentName() internal view virtual returns (string memory) {
        return vm.toString(block.chainid);
    }

    function _wire(Deployed memory d, address admin, address operator) internal {
        d.pool.grantRole(Roles.OPERATOR, address(d.lm));
        d.pool.setRiskManager(IRiskManager(address(d.risk)));
        d.risk.grantRole(Roles.OPERATOR, address(d.lm));
        d.escrow.grantRole(Roles.OPERATOR, address(d.lm));
        d.escrow.grantRole(Roles.OPERATOR, address(d.settlement));
        d.feeRouter.grantRole(Roles.OPERATOR, address(d.lm));
        d.lm.grantRole(Roles.OPERATOR, address(d.settlement));

        address[2] memory ops = [admin, operator];
        for (uint256 i; i < 2; ++i) {
            d.lm.grantRole(Roles.PRICER, ops[i]);
            d.lm.grantRole(Roles.COMPLIANCE, ops[i]);
            d.settlement.grantRole(Roles.KEEPER, ops[i]);
        }
        d.settlement.grantRole(Roles.TREASURY, admin);
        d.risk.grantRole(Roles.PAUSER, admin);
        d.risk.grantRole(Roles.RISK, admin);

        Stock[] memory s = stocks();
        for (uint256 i; i < s.length; ++i) {
            bytes32 id = pairId(s[i].symbol);
            d.lm.setPair(id, address(d.stocks[i]), true);
            // Pyth quotes USD per share; the pair rate is shares per USDC, so both invert.
            d.oracle
                .setPairOracle(
                    id,
                    OracleAdapter.Source(
                        IAggregatorV3(address(d.spotFeeds[i])), true, MAX_STALENESS
                    ),
                    OracleAdapter.Source(
                            IAggregatorV3(address(d.emaFeeds[i])), true, MAX_STALENESS
                        ),
                    MAX_SPOT_EMA_DEVIATION_BPS
                );
            if (block.chainid == LOCAL) {
                MockPyth(address(d.pyth)).setBoth(s[i].pythId, s[i].localPriceE5, 5000, -5);
            }
        }
    }

    /// @dev Pool capital and settlement float, all in test tokens.
    function _seed(Deployed memory d, address admin) internal {
        d.usdc.mint(admin, 2_000_000 * ONE);
        d.usdc.approve(address(d.pool), 1_000_000 * ONE);
        d.pool.deposit(1_000_000 * ONE, admin);
        d.usdc.approve(address(d.settlement), 1_000_000 * ONE);
        d.settlement.fundFloat(IERC20(address(d.usdc)), 1_000_000 * ONE);
        for (uint256 i; i < d.stocks.length; ++i) {
            d.stocks[i].mint(admin, 20_000 * ONE);
            d.stocks[i].approve(address(d.settlement), 20_000 * ONE);
            d.settlement.fundFloat(IERC20(address(d.stocks[i])), 20_000 * ONE);
        }
    }

    function _write(Deployed memory d, address operator) internal {
        string memory k = "stocks";
        vm.serializeAddress(k, "Pyth", address(d.pyth));
        vm.serializeAddress(k, "TestUSDC", address(d.usdc));
        vm.serializeAddress(k, "CertaPool", address(d.pool));
        vm.serializeAddress(k, "RiskManager", address(d.risk));
        vm.serializeAddress(k, "OracleAdapter", address(d.oracle));
        vm.serializeAddress(k, "CollateralEscrow", address(d.escrow));
        vm.serializeAddress(k, "FeeRouter", address(d.feeRouter));
        vm.serializeAddress(k, "LockManager", address(d.lm));
        vm.serializeAddress(k, "Settlement", address(d.settlement));
        vm.serializeAddress(k, "Operator", operator);
        Stock[] memory s = stocks();
        string memory json;
        for (uint256 i; i < s.length; ++i) {
            vm.serializeAddress(
                k, string.concat("PythFeed_", s[i].symbol, "_Spot"), address(d.spotFeeds[i])
            );
            vm.serializeAddress(
                k, string.concat("PythFeed_", s[i].symbol, "_Ema"), address(d.emaFeeds[i])
            );
            json =
                vm.serializeAddress(k, string.concat("Stock_t", s[i].symbol), address(d.stocks[i]));
        }
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", _deploymentName(), ".json");
        vm.writeJson(json, path);
        console.log("LockManager", address(d.lm));
        console.log("Settlement", address(d.settlement));
        console.log("Written to", path);
    }
}
