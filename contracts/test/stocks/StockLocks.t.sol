// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {CollateralEscrow} from "../../src/CollateralEscrow.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {LockManager} from "../../src/LockManager.sol";
import {OracleAdapter} from "../../src/OracleAdapter.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {Settlement} from "../../src/Settlement.sol";
import {TestToken} from "../../src/demo/TestToken.sol";
import {PythPriceFeed} from "../../src/oracles/PythPriceFeed.sol";
import {SandboxLockManager} from "../../src/sandbox/SandboxLockManager.sol";
import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";
import {ICertaPool} from "../../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../../src/interfaces/IFeeRouter.sol";
import {ILockManager} from "../../src/interfaces/ILockManager.sol";
import {IOracleAdapter} from "../../src/interfaces/IOracleAdapter.sol";
import {IPyth} from "../../src/interfaces/IPyth.sol";
import {IRiskManager} from "../../src/interfaces/IRiskManager.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";
import {MockPyth} from "../mocks/MockPyth.sol";

/// @notice Certa Stock Locks: the FX lock contracts, unchanged, for USDC against a tokenized
///         stock, priced by two PythPriceFeeds (spot and EMA) through OracleAdapter. Wired as
///         script/DeployStocksSandbox.s.sol wires Base Sepolia.
contract StockLocksTest is Test {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant ONE = 1e6;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    bytes32 internal constant AAPL_ID =
        0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36;
    bytes32 internal constant PAIR = keccak256("USDC/tAAPL");
    /// @dev 250.00000 USD per share, Pyth's usual equity exponent (-5).
    int64 internal constant PRICE_E5 = 25_000_000;

    MockPyth internal pyth;
    TestToken internal usdc;
    TestToken internal aapl;
    PythPriceFeed internal spot;
    PythPriceFeed internal ema;
    OracleAdapter internal oracle;
    CertaPool internal pool;
    RiskManager internal risk;
    CollateralEscrow internal escrow;
    FeeRouter internal feeRouter;
    SandboxLockManager internal lm;
    Settlement internal settlement;

    address internal admin = makeAddr("admin");
    address internal alice = makeAddr("alice");
    uint256 internal pricerKey = 0xB0B;
    address internal pricer;
    uint256 internal nonce = 1;

    function setUp() public {
        vm.chainId(BASE_SEPOLIA);
        vm.warp(1_800_000_000);
        pricer = vm.addr(pricerKey);
        vm.startPrank(admin);
        pyth = new MockPyth();
        pyth.setBoth(AAPL_ID, PRICE_E5, 12_500, -5);
        usdc = new TestToken(admin, "Certa Test USDC", "tUSDC", 10_000 * ONE, 1 days);
        aapl = new TestToken(admin, "Certa Test AAPL", "tAAPL", 10 * ONE, 1 days);
        spot = new PythPriceFeed(IPyth(address(pyth)), AAPL_ID, false, 100, "AAPL spot");
        ema = new PythPriceFeed(IPyth(address(pyth)), AAPL_ID, true, 100, "AAPL EMA");

        IERC20 u = IERC20(address(usdc));
        pool = new CertaPool(u, admin, 7 days);
        risk = new RiskManager(
            admin,
            ICertaPool(address(pool)),
            RiskManager.Limits({
                maxPerLock: 10_000 * ONE,
                maxPerCustomer: 50_000 * ONE,
                maxNetPerPair: 500_000 * ONE,
                maxUtilisationBps: 6000
            })
        );
        oracle = new OracleAdapter(admin);
        escrow = new CollateralEscrow(u, admin);
        feeRouter = new FeeRouter(u, address(pool), admin, admin, 5000);
        lm = new SandboxLockManager(
            admin,
            u,
            ICollateralEscrow(address(escrow)),
            ICertaPool(address(pool)),
            IRiskManager(address(risk)),
            IOracleAdapter(address(oracle)),
            IFeeRouter(address(feeRouter)),
            LockManager.Params({
                minTenor: 1 days,
                maxTenor: 365 days,
                minDepositBps: 1000,
                maxDepositBps: 3000,
                reserveBps: 2000,
                maxFeeBps: 100,
                maxQuoteDeviationBps: 800,
                maxMarkupBps: 0
            })
        );
        settlement = new Settlement(
            admin,
            ILockManager(address(lm)),
            ICollateralEscrow(address(escrow)),
            address(pool),
            2 days
        );
        pool.grantRole(Roles.OPERATOR, address(lm));
        pool.setRiskManager(IRiskManager(address(risk)));
        risk.grantRole(Roles.OPERATOR, address(lm));
        escrow.grantRole(Roles.OPERATOR, address(lm));
        escrow.grantRole(Roles.OPERATOR, address(settlement));
        feeRouter.grantRole(Roles.OPERATOR, address(lm));
        lm.grantRole(Roles.OPERATOR, address(settlement));
        lm.grantRole(Roles.PRICER, pricer);
        lm.grantRole(Roles.COMPLIANCE, admin);
        lm.grantRole(lm.TIME_TRAVEL(), admin);
        lm.setPair(PAIR, address(aapl), true);
        oracle.setPairOracle(
            PAIR,
            OracleAdapter.Source(IAggregatorV3(address(spot)), true, 10 minutes),
            OracleAdapter.Source(IAggregatorV3(address(ema)), true, 10 minutes),
            300
        );

        usdc.mint(admin, 2_000_000 * ONE);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(1_000_000 * ONE, admin);
        usdc.approve(address(settlement), type(uint256).max);
        settlement.fundFloat(u, 1_000_000 * ONE);
        aapl.mint(admin, 20_000 * ONE);
        aapl.approve(address(settlement), type(uint256).max);
        settlement.fundFloat(IERC20(address(aapl)), 20_000 * ONE);
        address[] memory kyb = new address[](1);
        kyb[0] = alice;
        lm.setKyb(kyb, true);
        vm.stopPrank();

        vm.startPrank(alice);
        usdc.faucet();
        aapl.faucet();
        usdc.approve(address(lm), type(uint256).max);
        usdc.approve(address(settlement), type(uint256).max);
        aapl.approve(address(settlement), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ PythPriceFeed

    function test_feed_normalisesPythExponentToEightDecimals() public view {
        (, int256 answer,, uint256 updatedAt,) = spot.latestRoundData();
        assertEq(answer, 250e8);
        assertEq(updatedAt, block.timestamp);
        assertEq(spot.decimals(), 8);
    }

    function test_feed_handlesAnyExponent() public {
        int32[4] memory expos = [int32(-8), -10, 0, 2];
        int64[4] memory prices = [int64(250e8), 250e10, 250, 3];
        int256[4] memory want = [int256(250e8), 250e8, 250e8, 300e8];
        for (uint256 i; i < 4; ++i) {
            pyth.setPrice(AAPL_ID, prices[i], 0, expos[i], block.timestamp);
            (, int256 answer,,,) = spot.latestRoundData();
            assertEq(answer, want[i]);
        }
    }

    function test_feed_readsEmaWhenAsked() public {
        pyth.setPrice(AAPL_ID, 26_000_000, 0, -5, block.timestamp);
        pyth.setEmaPrice(AAPL_ID, 25_500_000, 0, -5, block.timestamp - 5);
        (, int256 s,,,) = spot.latestRoundData();
        (, int256 e,, uint256 emaAt,) = ema.latestRoundData();
        assertEq(s, 260e8);
        assertEq(e, 255e8);
        assertEq(emaAt, block.timestamp - 5);
    }

    function test_feed_refusesNonPositivePrices() public {
        pyth.setPrice(AAPL_ID, 0, 0, -5, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(PythPriceFeed.NonPositivePrice.selector, int64(0)));
        spot.latestRoundData();
        pyth.setPrice(AAPL_ID, -1, 0, -5, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(PythPriceFeed.NonPositivePrice.selector, int64(-1)));
        spot.latestRoundData();
        // A price that rounds to zero at 8 decimals is refused too.
        pyth.setPrice(AAPL_ID, 1, 0, -12, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(PythPriceFeed.NonPositivePrice.selector, int64(1)));
        spot.latestRoundData();
    }

    function test_feed_refusesAWideConfidenceInterval() public {
        // 1% of 250.00000 is 2.50000: at the limit is accepted, one unit above is not.
        pyth.setPrice(AAPL_ID, PRICE_E5, 250_000, -5, block.timestamp);
        spot.latestRoundData();
        pyth.setPrice(AAPL_ID, PRICE_E5, 250_001, -5, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                PythPriceFeed.ConfidenceTooWide.selector, uint64(250_001), PRICE_E5
            )
        );
        spot.latestRoundData();
    }

    function test_feed_refusesAnOutlandishExponent() public {
        pyth.setPrice(AAPL_ID, PRICE_E5, 0, -19, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(PythPriceFeed.ExponentOutOfRange.selector, int32(-19))
        );
        spot.latestRoundData();
    }

    function test_feed_treatsAPublishTimeAheadOfTheBlockAsNow() public {
        pyth.setPrice(AAPL_ID, PRICE_E5, 0, -5, block.timestamp + 2);
        (,,, uint256 updatedAt,) = spot.latestRoundData();
        assertEq(updatedAt, block.timestamp);
    }

    function test_feed_constructorRefusesBadConfig() public {
        IPyth p = IPyth(address(pyth));
        vm.expectRevert(PythPriceFeed.InvalidConfig.selector);
        new PythPriceFeed(IPyth(address(0)), AAPL_ID, false, 100, "");
        vm.expectRevert(PythPriceFeed.InvalidConfig.selector);
        new PythPriceFeed(p, bytes32(0), false, 100, "");
        vm.expectRevert(PythPriceFeed.InvalidConfig.selector);
        new PythPriceFeed(p, AAPL_ID, false, 0, "");
        vm.expectRevert(PythPriceFeed.InvalidConfig.selector);
        new PythPriceFeed(p, AAPL_ID, false, 1001, "");
    }

    function test_feed_unpostedPriceReverts() public {
        PythPriceFeed none =
            new PythPriceFeed(IPyth(address(pyth)), keccak256("none"), false, 100, "none");
        vm.expectRevert(MockPyth.PriceFeedNotFound.selector);
        none.latestRoundData();
    }

    // ------------------------------------------------------------ OracleAdapter over Pyth

    function test_oracle_givesSharesPerUsdc() public view {
        // 1 / 250 = 0.004 shares per USDC.
        assertEq(oracle.price(PAIR), 0.004e18);
    }

    function test_oracle_refusesAStalePythPrice() public {
        uint256 publishedAt = block.timestamp;
        vm.warp(block.timestamp + 10 minutes + 1);
        vm.expectRevert(
            abi.encodeWithSelector(OracleAdapter.StalePrice.selector, address(spot), publishedAt)
        );
        oracle.price(PAIR);
    }

    function test_oracle_refusesWhenSpotAndEmaDisagree() public {
        // Spot 3.1% above the EMA: beyond the 3% band.
        pyth.setPrice(AAPL_ID, 25_775_000, 0, -5, block.timestamp);
        vm.expectRevert();
        oracle.price(PAIR);
        // 2.9% is inside it.
        pyth.setPrice(AAPL_ID, 25_725_000, 0, -5, block.timestamp);
        oracle.price(PAIR);
    }

    // ------------------------------------------------------------ stock locks end to end

    function test_buyLater_locksTodaysPrice_andSettlesSharesWhateverTheMarketDoes() public {
        // Alice must buy $5,000 of AAPL in 90 days; she locks 250 USD/share now.
        uint256 notional = 5_000 * ONE;
        Quote memory q = _quote(Side.SELL_BASE, notional, 90 days, 0.004e18);
        assertEq(q.receiveAmount, 20 * ONE); // 20 shares
        uint256 id = _create(q);
        assertEq(escrow.depositOf(id), q.deposit);

        // AAPL rallies to 400: the oracle no longer matters for this lock.
        pyth.setBoth(AAPL_ID, 40_000_000, 0, -5);
        vm.prank(admin);
        lm.advanceMaturity(id, uint64(block.timestamp));

        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 aaplBefore = aapl.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(aapl.balanceOf(alice) - aaplBefore, 20 * ONE);
        // She paid the notional and got her deposit back.
        assertEq(usdcBefore + q.deposit - usdc.balanceOf(alice), notional);
        assertEq(uint8(lm.getLock(id).status), uint8(LockStatus.Settled));
    }

    function test_sellLater_locksTodaysPrice_forSharesHeld() public {
        // Alice holds 4 shares and must sell them in 30 days: she locks $1,000 for them.
        uint256 usdcOut = 1_000 * ONE;
        Quote memory q = _quote(Side.BUY_BASE, usdcOut, 30 days, 0.004e18);
        assertEq(q.deliverAmount, 4 * ONE);
        uint256 id = _create(q);

        pyth.setBoth(AAPL_ID, 10_000_000, 0, -5); // AAPL falls to 100
        vm.prank(admin);
        lm.advanceMaturity(id, uint64(block.timestamp));
        uint256 usdcBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(usdc.balanceOf(alice) - usdcBefore, usdcOut + q.deposit);
        assertEq(aapl.balanceOf(alice), 6 * ONE);
    }

    function test_aStalePythPriceStopsNewLocksButNeverSettlement() public {
        uint256 id = _create(_quote(Side.SELL_BASE, 1_000 * ONE, 30 days, 0.004e18));
        vm.warp(block.timestamp + 1 hours);
        Quote memory q = _quote(Side.SELL_BASE, 1_000 * ONE, 30 days, 0.004e18);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(); // StalePrice
        lm.createLock(q, sig);

        vm.prank(admin);
        lm.advanceMaturity(id, uint64(block.timestamp));
        vm.prank(alice);
        settlement.settle(id);
        assertEq(uint8(lm.getLock(id).status), uint8(LockStatus.Settled));
    }

    function test_forwardPriceWithinTheCarryBandIsAccepted_beyondItIsNot() public {
        // A 1-year forward at 5% carry: 0.004 / 1.05 shares per USDC, 4.8% off spot.
        _create(_quote(Side.SELL_BASE, 1_000 * ONE, 365 days, 0.0038095238e18));
        // 10% off spot is refused.
        Quote memory q = _quote(Side.SELL_BASE, 1_000 * ONE, 365 days, 0.0036e18);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(LockManager.RateOffOracle.selector, 0.0036e18, 0.004e18)
        );
        lm.createLock(q, sig);
    }

    function test_depositBelowTenPercentIsRefused() public {
        Quote memory q = _quote(Side.SELL_BASE, 1_000 * ONE, 30 days, 0.004e18);
        q.deposit = 99 * ONE;
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                LockManager.DepositOutOfBounds.selector, 99 * ONE, 100 * ONE, 300 * ONE
            )
        );
        lm.createLock(q, sig);
    }

    // ------------------------------------------------------------ TestToken

    function test_testToken_faucetOncePerCooldown() public {
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                TestToken.FaucetCoolingDown.selector, uint64(block.timestamp + 1 days)
            )
        );
        usdc.faucet();
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        usdc.faucet();
        assertEq(usdc.balanceOf(alice), 20_000 * ONE);
    }

    function test_testToken_onlyMinterMints() public {
        bytes32 role = usdc.MINTER();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role
            )
        );
        usdc.mint(alice, 1);
    }

    function test_testToken_refusesMainnets() public {
        uint256[3] memory mainnets = [uint256(1), 8453, 42_161];
        for (uint256 i; i < 3; ++i) {
            vm.chainId(mainnets[i]);
            vm.expectRevert(abi.encodeWithSelector(TestToken.TestnetOnly.selector, mainnets[i]));
            new TestToken(admin, "x", "x", 1, 1);
        }
    }

    // ------------------------------------------------------------ helpers

    function _quote(Side side, uint256 usdcNotional, uint64 tenor, uint256 rate)
        internal
        returns (Quote memory q)
    {
        uint256 shares = (usdcNotional * rate) / WAD;
        q = Quote({
            customer: alice,
            receiver: alice,
            pairId: PAIR,
            side: side,
            deliverAmount: side == Side.SELL_BASE ? usdcNotional : shares,
            receiveAmount: side == Side.SELL_BASE ? shares : usdcNotional,
            rate: rate,
            fee: (usdcNotional * 25) / 10_000,
            partnerMarkup: 0,
            deposit: usdcNotional / 10,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 120,
            nonce: nonce++,
            partnerId: bytes32(0)
        });
    }

    function _sign(Quote memory q) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pricerKey, lm.hashQuote(q));
        return abi.encodePacked(r, s, v);
    }

    function _create(Quote memory q) internal returns (uint256 id) {
        bytes memory sig = _sign(q);
        vm.prank(alice);
        id = lm.createLock(q, sig);
    }
}
