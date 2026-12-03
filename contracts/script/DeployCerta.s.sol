// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../src/CertaPool.sol";
import {CollateralEscrow} from "../src/CollateralEscrow.sol";
import {FeeRouter} from "../src/FeeRouter.sol";
import {HedgeVault} from "../src/HedgeVault.sol";
import {LockManager} from "../src/LockManager.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";
import {RiskManager} from "../src/RiskManager.sol";
import {Settlement} from "../src/Settlement.sol";
import {PushedPriceFeed} from "../src/oracles/PushedPriceFeed.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IHedgePool} from "../src/interfaces/IHedgePool.sol";
import {ILockManager} from "../src/interfaces/ILockManager.sol";
import {IOracleAdapter} from "../src/interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";
import {IAggregatorV3} from "../src/interfaces/IAggregatorV3.sol";
import {Roles} from "../src/libraries/Roles.sol";

/// @notice Deploys and wires the whole Certa system, then writes every address to
///         deployments/<chainId>.json. Testnet/local only: the deployer holds every role.
///         On mainnet ADMIN must be a Safe, and roles go to separate keys.
/// @dev Env: DEPLOYER_PRIVATE_KEY (required except on chain 31337), MIN_TENOR seconds
///      (default 600 = 10 minutes on testnet/local), INITIAL_RATE_E8 (default 91800000).
///      Mainnet uses a 1-hour minimum tenor for intraday and weekend locks (decision
///      2026-12-02, replacing the Phase 1 7-day mainnet minimum).
contract DeployCerta is Script {
    bytes32 internal constant PAIR = keccak256("USDC/EURC");
    address internal constant USDC = 0x3600000000000000000000000000000000000000;
    /// @dev On-chain backstop for feed age. Deliberately looser than the pricing engine's
    ///      60 s quoting limit (`pricing.maxFeedStalenessSeconds` in the config package):
    ///      real feeds such as Chainlink EUR/USD update far less often than every minute.
    ///      Mirrored as `pricing.onchainMaxFeedStalenessSeconds` in the config package.
    uint32 internal constant ONCHAIN_MAX_STALENESS = 1 hours;
    address internal constant EURC_TESTNET = 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a;
    uint256 internal constant ANVIL_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    struct Deployed {
        CertaPool pool;
        RiskManager risk;
        OracleAdapter oracle;
        CollateralEscrow escrow;
        FeeRouter feeRouter;
        LockManager lm;
        Settlement settlement;
        PushedPriceFeed feedPrimary;
        PushedPriceFeed feedSecondary;
        HedgeVault hedgeVault;
    }

    function run() external returns (Deployed memory d) {
        require(
            block.chainid == 5042002 || block.chainid == 31337, "DeployCerta: testnet or local only"
        );
        uint256 key = block.chainid == 31337
            ? vm.envOr("DEPLOYER_PRIVATE_KEY", ANVIL_KEY)
            : vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        // Testnet/local default 10 minutes. Mainnet: 1 hour (decision 2026-12-02).
        uint64 minTenor = uint64(vm.envOr("MIN_TENOR", uint256(10 minutes)));
        int256 rateE8 = int256(vm.envOr("INITIAL_RATE_E8", uint256(91_800_000)));

        vm.startBroadcast(key);
        d = _deploy(deployer, minTenor);
        _wire(d, deployer, rateE8);
        _wireExtra(d, deployer);
        vm.stopBroadcast();

        _write(d);
    }

    function _deploy(address admin, uint64 minTenor) internal returns (Deployed memory d) {
        IERC20 usdc = IERC20(USDC);
        d.pool = new CertaPool(usdc, admin, 7 days);
        d.risk = new RiskManager(
            admin,
            ICertaPool(address(d.pool)),
            RiskManager.Limits({
                maxPerLock: 100_000e6,
                maxPerCustomer: 250_000e6,
                maxNetPerPair: 1_000_000e6,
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
                minTenor: minTenor,
                maxTenor: 365 days,
                minDepositBps: 500,
                maxDepositBps: 1000,
                reserveBps: 1000,
                maxFeeBps: 100,
                maxQuoteDeviationBps: 300,
                // Partner markup cap: 5% of the USDC notional (also the hard on-chain bound).
                maxMarkupBps: 500
            })
        );
        d.settlement = new Settlement(
            admin,
            ILockManager(address(d.lm)),
            ICollateralEscrow(address(d.escrow)),
            address(d.pool),
            48 hours
        );
        // v1.2 (approved 2026-12-02): at most 20% of pool assets at venues, 5% drawn per UTC
        // day. No venue is allowlisted at deploy: ADMIN adds each venue's deposit address.
        d.hedgeVault = new HedgeVault(admin, usdc, IHedgePool(address(d.pool)), 2000, 500);
        // Testnet stand-ins until a real EUR/USD oracle exists on Arc (see docs/decisions.md).
        d.feedPrimary = new PushedPriceFeed(admin, 8, "Testnet stand-in: EURC per USDC (primary)");
        d.feedSecondary = new PushedPriceFeed(admin, 8, "Testnet stand-in: StableFX EURC per USDC");
    }

    /// @dev The sandbox deployment (DeploySandbox.s.sol) overrides this; this script never
    ///      deploys anything but the production LockManager.
    function _newLockManager(address admin, Deployed memory d, LockManager.Params memory p)
        internal
        virtual
        returns (LockManager)
    {
        return new LockManager(
            admin,
            IERC20(USDC),
            ICollateralEscrow(address(d.escrow)),
            ICertaPool(address(d.pool)),
            IRiskManager(address(d.risk)),
            IOracleAdapter(address(d.oracle)),
            IFeeRouter(address(d.feeRouter)),
            p
        );
    }

    /// @dev Roles a derived deployment adds on top of `_wire`.
    function _wireExtra(Deployed memory d, address ops) internal virtual {}

    /// @dev deployments/<name>.json: the chain id for the main deployment.
    function _deploymentName() internal view virtual returns (string memory) {
        return vm.toString(block.chainid);
    }

    function _wire(Deployed memory d, address ops, int256 rateE8) internal {
        d.pool.grantRole(Roles.OPERATOR, address(d.lm));
        d.pool.setRiskManager(IRiskManager(address(d.risk)));
        d.pool.setHedgeVault(address(d.hedgeVault));
        d.risk.grantRole(Roles.OPERATOR, address(d.lm));
        d.escrow.grantRole(Roles.OPERATOR, address(d.lm));
        d.escrow.grantRole(Roles.OPERATOR, address(d.settlement));
        d.feeRouter.grantRole(Roles.OPERATOR, address(d.lm));
        d.lm.grantRole(Roles.OPERATOR, address(d.settlement));

        d.lm.grantRole(Roles.PRICER, ops);
        d.lm.grantRole(Roles.COMPLIANCE, ops);
        d.settlement.grantRole(Roles.KEEPER, ops);
        d.settlement.grantRole(Roles.TREASURY, ops);
        d.risk.grantRole(Roles.PAUSER, ops);
        d.risk.grantRole(Roles.RISK, ops);
        d.hedgeVault.grantRole(Roles.HEDGER, ops);
        d.hedgeVault.grantRole(Roles.PAUSER, ops);
        d.hedgeVault.grantRole(Roles.RISK, ops);
        d.feedPrimary.grantRole(Roles.FEEDER, ops);
        d.feedSecondary.grantRole(Roles.FEEDER, ops);

        address eurc =
            block.chainid == 5042002 || block.chainid == 31337 ? EURC_TESTNET : address(0);
        d.lm.setPair(PAIR, eurc, true);
        d.oracle
            .setPairOracle(
                PAIR,
                OracleAdapter.Source(
                    IAggregatorV3(address(d.feedPrimary)), false, ONCHAIN_MAX_STALENESS
                ),
                OracleAdapter.Source(
                    IAggregatorV3(address(d.feedSecondary)), false, ONCHAIN_MAX_STALENESS
                ),
                15
            );
        d.feedPrimary.push(rateE8);
        d.feedSecondary.push(rateE8);
    }

    function _write(Deployed memory d) internal {
        string memory k = "certa";
        vm.serializeAddress(k, "CertaPool", address(d.pool));
        vm.serializeAddress(k, "RiskManager", address(d.risk));
        vm.serializeAddress(k, "OracleAdapter", address(d.oracle));
        vm.serializeAddress(k, "CollateralEscrow", address(d.escrow));
        vm.serializeAddress(k, "FeeRouter", address(d.feeRouter));
        vm.serializeAddress(k, "LockManager", address(d.lm));
        vm.serializeAddress(k, "Settlement", address(d.settlement));
        vm.serializeAddress(k, "HedgeVault", address(d.hedgeVault));
        vm.serializeAddress(k, "PriceFeedPrimary", address(d.feedPrimary));
        string memory json = vm.serializeAddress(k, "PriceFeedSecondary", address(d.feedSecondary));

        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", _deploymentName(), ".json");
        // Keep earlier entries (e.g. Hello) in the same file.
        if (vm.exists(path)) {
            string memory old = vm.readFile(path);
            if (vm.keyExistsJson(old, ".Hello")) {
                json = vm.serializeAddress(k, "Hello", vm.parseJsonAddress(old, ".Hello"));
            }
        }
        vm.writeJson(json, path);
        console.log("LockManager", address(d.lm));
        console.log("Settlement", address(d.settlement));
        console.log("CertaPool", address(d.pool));
    }
}
