// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../src/CertaPool.sol";
import {CollateralEscrow} from "../src/CollateralEscrow.sol";
import {FeeRouter} from "../src/FeeRouter.sol";
import {HedgeVault} from "../src/HedgeVault.sol";
import {LockManager} from "../src/LockManager.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";
import {RiskManager} from "../src/RiskManager.sol";
import {Settlement} from "../src/Settlement.sol";
import {ICertaPool} from "../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../src/interfaces/IFeeRouter.sol";
import {IHedgePool} from "../src/interfaces/IHedgePool.sol";
import {ILockManager} from "../src/interfaces/ILockManager.sol";
import {IOracleAdapter} from "../src/interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../src/interfaces/IRiskManager.sol";
import {IAggregatorV3} from "../src/interfaces/IAggregatorV3.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../src/libraries/Types.sol";
import {MockAggregator} from "./mocks/MockAggregator.sol";
import {MockToken} from "./mocks/MockToken.sol";

/// @notice Deploys and wires the full Certa system the same way the deploy script does.
abstract contract Base is Test {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant USDC = 1e6; // one whole token in minor units
    bytes32 internal constant PAIR = keccak256("USDC/EURC");
    uint256 internal constant RATE = 0.918e18; // EURC per USDC
    uint64 internal constant NOTICE = 7 days;
    uint64 internal constant GRACE = 48 hours;

    MockToken internal usdc;
    MockToken internal eurc;
    MockAggregator internal feedA; // EUR/USD, 8 decimals, inverted
    MockAggregator internal feedB; // EURC per USDC, 8 decimals, direct

    CertaPool internal pool;
    RiskManager internal risk;
    OracleAdapter internal oracle;
    CollateralEscrow internal escrow;
    FeeRouter internal feeRouter;
    LockManager internal lm;
    Settlement internal settlement;
    HedgeVault internal vault;

    address internal admin = makeAddr("admin");
    address internal keeper = makeAddr("keeper");
    address internal riskOfficer = makeAddr("risk");
    address internal pauser = makeAddr("pauser");
    address internal compliance = makeAddr("compliance");
    address internal treasury = makeAddr("treasury");
    address internal lp = makeAddr("lp");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");
    address internal hedger = makeAddr("hedger");
    address internal venueA = makeAddr("venueA");
    uint256 internal pricerKey = 0xA11CE;
    address internal pricer;

    uint256 internal nonce = 1;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        pricer = vm.addr(pricerKey);
        usdc = new MockToken("USD Coin", "USDC");
        eurc = new MockToken("Euro Coin", "EURC");
        feedA = new MockAggregator(8, 108_932_462); // 1.08932462 USD per EUR
        feedB = new MockAggregator(8, 91_800_000); // 0.918 EURC per USDC

        _deploySystem(defaultLimits(), defaultParams());

        // Liquidity: LP backs locks, treasury funds the settlement float.
        _mintAndApprove(lp, address(pool), 1_000_000 * USDC, 0);
        vm.prank(lp);
        pool.deposit(1_000_000 * USDC, lp);
        eurc.mint(address(this), 10_000_000 * USDC);
        usdc.mint(address(this), 10_000_000 * USDC);
        eurc.approve(address(settlement), type(uint256).max);
        usdc.approve(address(settlement), type(uint256).max);
        settlement.fundFloat(IERC20(address(eurc)), 5_000_000 * USDC);
        settlement.fundFloat(IERC20(address(usdc)), 5_000_000 * USDC);

        for (uint256 i; i < 2; ++i) {
            address c = i == 0 ? alice : bob;
            _mintAndApprove(c, address(lm), 1_000_000 * USDC, 0);
            _mintAndApprove(c, address(settlement), 1_000_000 * USDC, 1_000_000 * USDC);
        }
        address[] memory kyb = new address[](2);
        kyb[0] = alice;
        kyb[1] = bob;
        vm.prank(compliance);
        lm.setKyb(kyb, true);
    }

    function defaultLimits() internal pure returns (RiskManager.Limits memory) {
        return RiskManager.Limits({
            maxPerLock: 50_000 * USDC,
            maxPerCustomer: 250_000 * USDC,
            maxNetPerPair: 1_000_000 * USDC,
            maxUtilisationBps: 6000
        });
    }

    function defaultParams() internal pure returns (LockManager.Params memory) {
        return LockManager.Params({
            minTenor: 7 days,
            maxTenor: 365 days,
            minDepositBps: 500,
            maxDepositBps: 1000,
            reserveBps: 1000,
            maxFeeBps: 100,
            maxQuoteDeviationBps: 300,
            maxMarkupBps: 500
        });
    }

    function _deploySystem(RiskManager.Limits memory limits, LockManager.Params memory params)
        internal
    {
        pool = new CertaPool(IERC20(address(usdc)), admin, NOTICE);
        risk = new RiskManager(admin, ICertaPool(address(pool)), limits);
        oracle = new OracleAdapter(admin);
        escrow = new CollateralEscrow(IERC20(address(usdc)), admin);
        feeRouter = new FeeRouter(IERC20(address(usdc)), address(pool), treasury, admin, 5000);
        lm = _newLockManager(params);
        settlement = new Settlement(
            admin,
            ILockManager(address(lm)),
            ICollateralEscrow(address(escrow)),
            address(pool),
            GRACE
        );
        // v1.2: 20% of pool assets may be out at venues, 5% drawn per UTC day.
        vault = new HedgeVault(admin, IERC20(address(usdc)), IHedgePool(address(pool)), 2000, 500);

        vm.startPrank(admin);
        pool.setHedgeVault(address(vault));
        vault.grantRole(Roles.HEDGER, hedger);
        vault.grantRole(Roles.PAUSER, pauser);
        vault.grantRole(Roles.RISK, riskOfficer);
        vault.setVenue(venueA, true);
        pool.grantRole(Roles.OPERATOR, address(lm));
        pool.setRiskManager(IRiskManager(address(risk)));
        risk.grantRole(Roles.OPERATOR, address(lm));
        escrow.grantRole(Roles.OPERATOR, address(lm));
        escrow.grantRole(Roles.OPERATOR, address(settlement));
        feeRouter.grantRole(Roles.OPERATOR, address(lm));
        lm.grantRole(Roles.OPERATOR, address(settlement));
        lm.grantRole(Roles.PRICER, pricer);
        lm.grantRole(Roles.COMPLIANCE, compliance);
        settlement.grantRole(Roles.KEEPER, keeper);
        settlement.grantRole(Roles.TREASURY, treasury);
        risk.grantRole(Roles.PAUSER, pauser);
        risk.grantRole(Roles.RISK, riskOfficer);
        lm.setPair(PAIR, address(eurc), true);
        oracle.setPairOracle(
            PAIR,
            OracleAdapter.Source(IAggregatorV3(address(feedA)), true, 1 hours),
            OracleAdapter.Source(IAggregatorV3(address(feedB)), false, 1 hours),
            15
        );
        vm.stopPrank();
    }

    /// @dev Overridden by the sandbox tests to deploy SandboxLockManager instead.
    function _newLockManager(LockManager.Params memory params)
        internal
        virtual
        returns (LockManager)
    {
        return new LockManager(
            admin,
            IERC20(address(usdc)),
            ICollateralEscrow(address(escrow)),
            ICertaPool(address(pool)),
            IRiskManager(address(risk)),
            IOracleAdapter(address(oracle)),
            IFeeRouter(address(feeRouter)),
            params
        );
    }

    function _mintAndApprove(address who, address spender, uint256 usdcAmt, uint256 eurcAmt)
        internal
    {
        usdc.mint(who, usdcAmt);
        eurc.mint(who, eurcAmt);
        vm.startPrank(who);
        usdc.approve(spender, type(uint256).max);
        eurc.approve(spender, type(uint256).max);
        vm.stopPrank();
    }

    /// @dev Moves both feeds to `rate` (EURC per USDC) and refreshes their timestamps.
    function _setMarket(uint256 rate) internal {
        feedB.set(int256(rate / 1e10));
        feedA.set(int256((WAD * 1e8) / rate));
    }

    function _quote(address customer, Side side, uint256 usdcNotional, uint64 tenor)
        internal
        returns (Quote memory q)
    {
        return _quoteAt(customer, side, usdcNotional, tenor, RATE);
    }

    function _quoteAt(address customer, Side side, uint256 usdcNotional, uint64 tenor, uint256 rate)
        internal
        returns (Quote memory q)
    {
        uint256 quoteAmt = (usdcNotional * rate) / WAD;
        q = Quote({
            customer: customer,
            receiver: customer,
            pairId: PAIR,
            side: side,
            deliverAmount: side == Side.SELL_BASE ? usdcNotional : quoteAmt,
            receiveAmount: side == Side.SELL_BASE ? quoteAmt : usdcNotional,
            rate: rate,
            fee: (usdcNotional * 30) / 10_000,
            partnerMarkup: 0,
            // v1.2: the minimum deposit rounds up.
            deposit: (usdcNotional * 500 + 9_999) / 10_000,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 30,
            nonce: nonce++,
            partnerId: bytes32(0)
        });
    }

    function _sign(Quote memory q) internal view returns (bytes memory) {
        return _signDigest(pricerKey, lm.hashQuote(q));
    }

    function _signCancel(CancelQuote memory c) internal view returns (bytes memory) {
        return _signDigest(pricerKey, lm.hashCancelQuote(c));
    }

    function _signDigest(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _create(Quote memory q) internal returns (uint256 id) {
        bytes memory sig = _sign(q);
        vm.prank(q.customer);
        id = lm.createLock(q, sig);
    }

    function _lock(uint256 id) internal view returns (Lock memory) {
        return lm.getLock(id);
    }
}
