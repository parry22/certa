// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {CollateralEscrow} from "../../src/CollateralEscrow.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {ICertaPool} from "../../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../../src/interfaces/IFeeRouter.sol";
import {IRiskManager} from "../../src/interfaces/IRiskManager.sol";
import {PullPayer} from "../../src/libraries/PullPayer.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {SandboxStockLockManager} from "../../src/sandbox/SandboxStockLockManager.sol";
import {B20NavOracle} from "../../src/stocks/B20NavOracle.sol";
import {StockLockManager} from "../../src/stocks/StockLockManager.sol";
import {IAggregatorV3Rounds} from "../../src/stocks/interfaces/IB20.sol";
import {
    Direction,
    Product,
    StockLock,
    StockLockStatus,
    StockQuote,
    StockSettlement
} from "../../src/stocks/StockTypes.sol";
import {MirroredNavFeed} from "../../src/stocks/standins/MirroredNavFeed.sol";
import {StandInB20Registry} from "../../src/stocks/standins/StandInB20Registry.sol";
import {StandInB20Token} from "../../src/stocks/standins/StandInB20Token.sol";
import {TestnetOnly} from "../../src/stocks/standins/Testnet.sol";
import {MockToken} from "../mocks/MockToken.sol";

contract StockLocksTest is Test {
    uint256 internal constant USDC = 1e6;
    uint256 internal constant SHARE = 1e8; // one whole B20 token
    uint256 internal constant NAV = 300e18;
    uint256 internal constant MULT = 1.0005e18;
    bytes32 internal constant AAPL = keccak256("AAPL");
    uint64 internal constant GRACE = 2 days;

    MockToken internal usdc;
    StandInB20Token internal aaplc;
    StandInB20Registry internal registry;
    MirroredNavFeed internal feed;
    B20NavOracle internal oracle;
    CertaPool internal pool;
    RiskManager internal risk;
    CollateralEscrow internal escrow;
    FeeRouter internal feeRouter;
    SandboxStockLockManager internal slm;

    address internal admin = makeAddr("admin");
    address internal keeper = makeAddr("keeper");
    address internal feeder = makeAddr("feeder");
    address internal treasury = makeAddr("treasury");
    address internal lp = makeAddr("lp");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");
    uint256 internal pricerKey = 0xB0B;
    uint256 internal nonce = 1;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockToken("USD Coin", "USDC");
        aaplc = new StandInB20Token(admin, "AAPLc stand-in", "AAPLc", address(0xb200), MULT);
        registry = new StandInB20Registry(admin);
        feed = new MirroredNavFeed(admin, "Coinbase AAPL", address(0x787f));
        oracle = new B20NavOracle(admin, registry);
        pool = new CertaPool(IERC20(address(usdc)), admin, 7 days);
        risk = new RiskManager(
            admin,
            ICertaPool(address(pool)),
            RiskManager.Limits({
                maxPerLock: 50_000 * USDC,
                maxPerCustomer: 250_000 * USDC,
                maxNetPerPair: 1_000_000 * USDC,
                maxUtilisationBps: 6000
            })
        );
        escrow = new CollateralEscrow(IERC20(address(usdc)), admin);
        feeRouter = new FeeRouter(IERC20(address(usdc)), address(pool), treasury, admin, 5000);
        slm = new SandboxStockLockManager(
            admin,
            IERC20(address(usdc)),
            ICollateralEscrow(address(escrow)),
            ICertaPool(address(pool)),
            IRiskManager(address(risk)),
            oracle,
            IFeeRouter(address(feeRouter)),
            params()
        );

        vm.startPrank(admin);
        pool.grantRole(Roles.OPERATOR, address(slm));
        pool.setRiskManager(IRiskManager(address(risk)));
        risk.grantRole(Roles.OPERATOR, address(slm));
        escrow.grantRole(Roles.OPERATOR, address(slm));
        feeRouter.grantRole(Roles.OPERATOR, address(slm));
        slm.grantRole(Roles.PRICER, vm.addr(pricerKey));
        slm.grantRole(Roles.COMPLIANCE, admin);
        slm.grantRole(Roles.KEEPER, keeper);
        slm.grantRole(Roles.TREASURY, treasury);
        slm.grantRole(slm.TIME_TRAVEL(), keeper);
        feed.grantRole(Roles.FEEDER, feeder);
        aaplc.grantRole(Roles.FEEDER, feeder);
        oracle.setStock(AAPL, address(aaplc), IAggregatorV3Rounds(address(feed)), 4 days);
        slm.setStock(AAPL, true);
        address[] memory kyb = new address[](2);
        kyb[0] = alice;
        kyb[1] = bob;
        slm.setKyb(kyb, true);
        vm.stopPrank();

        _mirror(NAV);

        usdc.mint(lp, 1_000_000 * USDC);
        vm.startPrank(lp);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(1_000_000 * USDC, lp);
        vm.stopPrank();
        usdc.mint(address(this), 1_000_000 * USDC);
        usdc.approve(address(slm), type(uint256).max);
        slm.fundFloat(1_000_000 * USDC);
        for (uint256 i; i < 2; ++i) {
            address c = i == 0 ? alice : bob;
            usdc.mint(c, 100_000 * USDC);
            vm.prank(c);
            usdc.approve(address(slm), type(uint256).max);
        }
    }

    function params() internal pure returns (StockLockManager.Params memory) {
        return StockLockManager.Params({
            minTenor: 1 days,
            maxTenor: 365 days,
            gracePeriod: GRACE,
            minDepositBps: 1000,
            maxDepositBps: 3000,
            reserveBps: 2000,
            maxFeeBps: 100,
            maxQuoteDeviationBps: 800,
            maxCollarBandBps: 4000,
            maxMarkupBps: 0
        });
    }

    // ---------------------------------------------------------------- helpers

    function _mirror(uint256 navWad) internal returns (uint80) {
        vm.prank(feeder);
        feed.mirror(int256(navWad / 1e10), uint64(block.timestamp));
        return feed.latestRound();
    }

    function _quote(
        address customer,
        Product product,
        Direction d,
        uint256 qty,
        uint256 lo,
        uint256 hi,
        uint64 tenor
    ) internal returns (StockQuote memory q) {
        uint256 notional = (qty * NAV) / 1e20;
        q = StockQuote({
            customer: customer,
            stockId: AAPL,
            product: product,
            direction: d,
            quantity: qty,
            lowerStrike: lo,
            upperStrike: hi,
            deposit: (notional * 1500) / 10_000,
            fee: (notional * 30) / 10_000,
            partnerMarkup: 0,
            partnerId: bytes32(0),
            eventTime: product == Product.EarningsLock ? uint64(block.timestamp) + tenor / 2 : 0,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 60,
            nonce: nonce++
        });
    }

    function _forward(address customer, Direction d, uint256 qty, uint256 strike)
        internal
        returns (StockQuote memory)
    {
        return _quote(customer, Product.Forward, d, qty, strike, strike, 30 days);
    }

    function _sign(StockQuote memory q) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pricerKey, slm.hashQuote(q));
        return abi.encodePacked(r, s, v);
    }

    function _create(StockQuote memory q) internal returns (uint256 id) {
        bytes memory sig = _sign(q);
        vm.prank(q.customer);
        id = slm.createLock(q, sig);
    }

    /// @dev Warp to maturity and publish the settlement NAV as the first round at maturity.
    function _mature(uint256 id, uint256 navWad) internal returns (uint80) {
        vm.warp(slm.getLock(id).maturity);
        return _mirror(navWad);
    }

    function _settleAs(address who, uint256 id, uint80 round) internal {
        vm.prank(who);
        slm.settle(id, round);
    }

    // ---------------------------------------------------------------- create

    function test_create_mintsNftTakesDepositFeeAndReserves() public {
        StockQuote memory q = _forward(alice, Direction.Long, 10 * SHARE, NAV);
        uint256 before = usdc.balanceOf(alice);
        uint256 id = _create(q);

        assertEq(slm.ownerOf(id), alice);
        StockLock memory l = slm.getLock(id);
        assertEq(uint8(l.status), uint8(StockLockStatus.Active));
        assertEq(l.usdcNotional, 3_000 * USDC);
        assertEq(l.multiplierAtLock, MULT);
        assertEq(l.reserve, 600 * USDC);
        assertEq(before - usdc.balanceOf(alice), q.deposit + q.fee);
        assertEq(escrow.depositOf(id), 450 * USDC);
        assertEq(pool.reserveOf(id), 600 * USDC);
        assertEq(risk.customerExposure(alice), 3_000 * USDC);
    }

    function test_create_refusesBadQuotes() public {
        StockQuote memory q = _forward(alice, Direction.Long, 10 * SHARE, NAV);
        bytes memory sig = _sign(q);
        vm.prank(bob);
        vm.expectRevert(StockLockManager.NotCustomer.selector);
        slm.createLock(q, sig);

        q = _forward(stranger, Direction.Long, 10 * SHARE, NAV);
        sig = _sign(q);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(StockLockManager.NotKybApproved.selector, stranger));
        slm.createLock(q, sig);

        q = _forward(alice, Direction.Long, 10 * SHARE, NAV);
        sig = _sign(q);
        q.quantity += 1;
        vm.prank(alice);
        vm.expectRevert(StockLockManager.InvalidSignature.selector);
        slm.createLock(q, sig);

        // Forward strike more than 8% off the NAV.
        q = _forward(alice, Direction.Long, 10 * SHARE, (NAV * 109) / 100);
        sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(StockLockManager.StrikeOffOracle.selector, q.lowerStrike, NAV)
        );
        slm.createLock(q, sig);
    }

    function test_create_productsMustMatchTheirStrikes() public {
        // A forward with a band, and a collar on one price.
        StockQuote memory q =
            _quote(alice, Product.Forward, Direction.Long, SHARE, 290e18, 310e18, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(StockLockManager.InvalidStrikes.selector);
        slm.createLock(q, sig);

        q = _quote(alice, Product.Collar, Direction.Long, SHARE, NAV, NAV, 30 days);
        sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(StockLockManager.InvalidStrikes.selector);
        slm.createLock(q, sig);

        // Collar strike outside the 40% band.
        q = _quote(alice, Product.Collar, Direction.Long, SHARE, 170e18, 330e18, 30 days);
        sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(StockLockManager.StrikeOffOracle.selector, 170e18, NAV)
        );
        slm.createLock(q, sig);
    }

    function test_create_earningsLockNeedsTheEventInsideTheLock() public {
        StockQuote memory q =
            _quote(alice, Product.EarningsLock, Direction.Long, SHARE, NAV, NAV, 10 days);
        _create(q); // event at day 5 of 10

        q = _quote(alice, Product.EarningsLock, Direction.Long, SHARE, NAV, NAV, 10 days);
        q.eventTime = q.maturity;
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(StockLockManager.InvalidEventTime.selector, q.maturity)
        );
        slm.createLock(q, sig);

        // An earnings lock may also lock a band.
        q = _quote(alice, Product.EarningsLock, Direction.Short, SHARE, 280e18, 320e18, 10 days);
        _create(q);

        // Only an earnings lock carries an event.
        q = _forward(alice, Direction.Long, SHARE, NAV);
        q.eventTime = uint64(block.timestamp) + 1 days;
        sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(StockLockManager.InvalidEventTime.selector, q.eventTime)
        );
        slm.createLock(q, sig);
    }

    function test_create_refusedWhileOraclePausedOrStale() public {
        vm.prank(admin);
        registry.setOraclePaused(address(aaplc), true);
        StockQuote memory q = _forward(alice, Direction.Long, SHARE, NAV);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(B20NavOracle.OraclePaused.selector, AAPL));
        slm.createLock(q, sig);

        vm.prank(admin);
        registry.setOraclePaused(address(aaplc), false);
        uint256 at = block.timestamp;
        vm.warp(at + 4 days + 1);
        q = _forward(alice, Direction.Long, SHARE, NAV);
        sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(B20NavOracle.StalePrice.selector, at, 4 days));
        slm.createLock(q, sig);
    }

    // ---------------------------------------------------------------- forward payoffs

    function test_longForward_gainPaidFromFloatWithDeposit() public {
        uint256 id = _create(_forward(alice, Direction.Long, 10 * SHARE, NAV));
        uint80 round = _mature(id, 330e18);
        uint256 before = usdc.balanceOf(alice);
        _settleAs(alice, id, round);

        assertEq(usdc.balanceOf(alice) - before, 300 * USDC + 450 * USDC);
        StockSettlement memory s = slm.getSettlement(id);
        assertEq(s.nav, 330e18);
        assertEq(s.pnl, int256(300 * USDC));
        assertEq(uint8(slm.getLock(id).status), uint8(StockLockStatus.Settled));
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);
    }

    function test_longForward_lossTakenFromDeposit() public {
        uint256 id = _create(_forward(alice, Direction.Long, 10 * SHARE, NAV));
        uint80 round = _mature(id, 290e18);
        uint256 floatBefore = slm.floatAvailable();
        uint256 before = usdc.balanceOf(alice);
        _settleAs(keeper, id, round);

        assertEq(usdc.balanceOf(alice) - before, 350 * USDC);
        assertEq(slm.floatAvailable() - floatBefore, 100 * USDC);
        assertEq(slm.getSettlement(id).pnl, -int256(100 * USDC));
    }

    function test_shortForward_lossBeyondDepositPulledFromHolder() public {
        uint256 id = _create(_forward(alice, Direction.Short, 10 * SHARE, NAV));
        uint80 round = _mature(id, 360e18); // loss 600, deposit 450
        uint256 floatBefore = slm.floatAvailable();
        uint256 before = usdc.balanceOf(alice);
        _settleAs(alice, id, round);

        assertEq(before - usdc.balanceOf(alice), 150 * USDC);
        assertEq(slm.floatAvailable() - floatBefore, 600 * USDC);
    }

    // ---------------------------------------------------------------- collars

    function test_longCollar_paysOnlyOutsideTheBand() public {
        uint256[3] memory navs = [uint256(350e18), 250e18, 310e18];
        int256[3] memory pnls = [int256(20 * USDC), -int256(20 * USDC), int256(0)];
        for (uint256 i; i < 3; ++i) {
            uint256 id = _create(
                _quote(alice, Product.Collar, Direction.Long, SHARE, 270e18, 330e18, 30 days)
            );
            assertEq(slm.payoff(id, navs[i]), pnls[i]);
        }
    }

    function test_shortCollar_settlesAtTheFloor() public {
        uint256 id = _create(
            _quote(alice, Product.Collar, Direction.Short, 10 * SHARE, 270e18, 330e18, 30 days)
        );
        uint80 round = _mature(id, 240e18); // below the floor: seller receives 270, gains 30/token
        uint256 before = usdc.balanceOf(alice);
        _settleAs(alice, id, round);
        assertEq(usdc.balanceOf(alice) - before, 300 * USDC + 450 * USDC);
    }

    function testFuzz_payoff_longAndShortMirror(uint256 nav, uint256 lo, uint256 width) public {
        nav = bound(nav, 1e18, 10_000e18);
        lo = bound(lo, 200e18, 300e18);
        width = bound(width, 0, 100e18);
        StockQuote memory ql = _quote(
            alice,
            width == 0 ? Product.Forward : Product.Collar,
            Direction.Long,
            SHARE,
            lo,
            lo + width,
            30 days
        );
        StockQuote memory qs = _quote(
            alice, ql.product, Direction.Short, SHARE, ql.lowerStrike, ql.upperStrike, 30 days
        );
        // Keep strikes acceptable to the oracle checks.
        vm.assume(width != 0 || (lo >= 276e18 && lo <= 324e18));
        uint256 a = _create(ql);
        uint256 b = _create(qs);
        int256 pa = slm.payoff(a, nav);
        int256 pb = slm.payoff(b, nav);
        // Equal and opposite, except a loss rounds up by at most one unit.
        assertLe(pa + pb, int256(0));
        assertGe(pa + pb, -int256(1));
    }

    // ---------------------------------------------------------------- NFT

    function test_transfer_settlementAndDepositFollowTheHolder() public {
        uint256 id = _create(_forward(alice, Direction.Long, 10 * SHARE, NAV));
        vm.prank(alice);
        slm.transferFrom(alice, bob, id);

        uint80 round = _mature(id, 320e18);
        vm.prank(alice);
        vm.expectRevert(StockLockManager.NotHolderOrKeeper.selector);
        slm.settle(id, round);

        uint256 before = usdc.balanceOf(bob);
        _settleAs(bob, id, round);
        assertEq(usdc.balanceOf(bob) - before, 200 * USDC + 450 * USDC);
        // Exposure was recorded against the creator and is released from them.
        assertEq(risk.customerExposure(alice), 0);
    }

    function test_transfer_onlyToApprovedAccountsWhileRestricted() public {
        uint256 id = _create(_forward(alice, Direction.Long, SHARE, NAV));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StockLockManager.NotKybApproved.selector, stranger));
        slm.transferFrom(alice, stranger, id);

        vm.prank(admin);
        slm.setTransfersRestricted(false);
        vm.prank(alice);
        slm.transferFrom(alice, stranger, id);
        assertEq(slm.ownerOf(id), stranger);
    }

    function test_tokenURI_usesTheBaseURI() public {
        uint256 id = _create(_forward(alice, Direction.Long, SHARE, NAV));
        vm.prank(admin);
        slm.setBaseURI("https://certa-stocks.vercel.app/api/locks/");
        assertEq(slm.tokenURI(id), "https://certa-stocks.vercel.app/api/locks/1");
        assertTrue(slm.supportsInterface(0x80ac58cd)); // ERC-721
    }

    // ---------------------------------------------------------------- settlement rules

    function test_settle_onlyAtTheFirstRoundAtOrAfterMaturity() public {
        uint256 id = _create(_forward(alice, Direction.Long, SHARE, NAV));
        uint64 maturity = slm.getLock(id).maturity;
        vm.warp(maturity - 1);
        uint80 before = _mirror(310e18);
        vm.warp(maturity + 1 hours);
        uint80 first = _mirror(320e18);
        vm.warp(maturity + 2 hours);
        uint80 later = _mirror(400e18);

        vm.startPrank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(B20NavOracle.NotFirstRoundAtMaturity.selector, before)
        );
        slm.settle(id, before);
        vm.expectRevert(
            abi.encodeWithSelector(B20NavOracle.NotFirstRoundAtMaturity.selector, later)
        );
        slm.settle(id, later);
        slm.settle(id, first);
        vm.stopPrank();
        assertEq(slm.getSettlement(id).nav, 320e18);
    }

    function test_settle_refusedBeforeMaturityAndWhileOraclePaused() public {
        uint256 id = _create(_forward(alice, Direction.Long, SHARE, NAV));
        uint64 maturity = slm.getLock(id).maturity;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StockLockManager.NotMatured.selector, maturity));
        slm.settle(id, 1);

        uint80 round = _mature(id, 310e18);
        vm.prank(admin);
        registry.setOraclePaused(address(aaplc), true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(B20NavOracle.OraclePaused.selector, AAPL));
        slm.settle(id, round);

        vm.prank(admin);
        registry.setOraclePaused(address(aaplc), false);
        _settleAs(alice, id, round);
    }

    function test_settle_recordsTheMultiplierAfterACorporateAction() public {
        uint256 id = _create(_forward(alice, Direction.Long, SHARE, NAV));
        vm.prank(feeder);
        aaplc.setMultiplier(1.01e18); // a dividend reinvested into the token
        uint80 round = _mature(id, 303e18); // the NAV carries the dividend
        _settleAs(alice, id, round);
        StockSettlement memory s = slm.getSettlement(id);
        assertEq(s.multiplier, 1.01e18);
        assertEq(slm.getLock(id).multiplierAtLock, MULT);
        assertEq(s.pnl, int256(3 * USDC));
    }

    function test_settle_owesTheGainWhenTheFloatIsShort() public {
        uint256 id = _create(_forward(alice, Direction.Long, 100 * SHARE, NAV));
        uint256 floatAll = slm.floatAvailable();
        vm.prank(treasury);
        slm.withdrawFloat(floatAll, treasury);

        uint80 round = _mature(id, 310e18);
        _settleAs(alice, id, round);
        assertEq(slm.claimable(address(usdc), alice), 1_000 * USDC);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                PullPayer.ClaimNotYetFunded.selector, address(usdc), 1_000 * USDC, 0
            )
        );
        slm.claim(address(usdc));
        usdc.mint(address(this), 1_000 * USDC);
        slm.fundFloat(1_000 * USDC);
        vm.prank(alice);
        slm.claim(address(usdc));
        assertEq(slm.claimable(address(usdc), alice), 0);
    }

    function test_default_seizesDepositOnlyWhenItDoesNotCoverTheLoss() public {
        uint256 a = _create(_forward(alice, Direction.Short, 10 * SHARE, NAV));
        uint256 b = _create(_forward(alice, Direction.Short, 10 * SHARE, NAV));
        uint80 round = _mature(a, 360e18); // loss 600 > deposit 450

        uint256 defaultAt = slm.defaultableAt(a);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(StockLockManager.GraceNotElapsed.selector, defaultAt)
        );
        slm.settleDefault(a, round);

        vm.warp(block.timestamp + GRACE);
        uint256 floatBefore = slm.floatAvailable();
        vm.prank(keeper);
        slm.settleDefault(a, round);
        assertEq(uint8(slm.getLock(a).status), uint8(StockLockStatus.Defaulted));
        assertEq(slm.floatAvailable() - floatBefore, 450 * USDC);

        // b matured at the same time; at a NAV the deposit covers, a keeper must settle it.
        uint64 maturityB = slm.getLock(b).maturity;
        vm.prank(feeder);
        feed.mirror(int256(310e8), maturityB); // same updatedAt as `round`
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(B20NavOracle.NotFirstRoundAtMaturity.selector, round + 1)
        );
        slm.settleDefault(b, round + 1);
    }

    function test_default_refusedWhenTheDepositCoversTheLoss() public {
        uint256 id = _create(_forward(alice, Direction.Short, 10 * SHARE, NAV));
        uint80 round = _mature(id, 320e18); // loss 200 < deposit 450
        vm.warp(block.timestamp + GRACE);
        vm.prank(keeper);
        vm.expectRevert(StockLockManager.DepositCoversLoss.selector);
        slm.settleDefault(id, round);
        _settleAs(keeper, id, round);
    }

    // ---------------------------------------------------------------- sandbox and stand-ins

    function test_timeTravel_movesMaturityAndEventEarlier() public {
        uint256 id =
            _create(_quote(alice, Product.EarningsLock, Direction.Long, SHARE, NAV, NAV, 20 days));
        bytes32 role = slm.TIME_TRAVEL();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role
            )
        );
        slm.advanceMaturity(id, uint64(block.timestamp));

        vm.warp(block.timestamp + 1 hours);
        vm.prank(keeper);
        slm.advanceMaturity(id, uint64(block.timestamp));
        StockLock memory l = slm.getLock(id);
        assertEq(l.maturity, block.timestamp);
        assertEq(l.eventTime, block.timestamp);
        uint80 round = _mirror(NAV);
        _settleAs(alice, id, round);
    }

    function test_standIns_refuseMainnets() public {
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(TestnetOnly.TestnetOnlyChain.selector, 8453));
        new StandInB20Registry(admin);
        vm.expectRevert(abi.encodeWithSelector(TestnetOnly.TestnetOnlyChain.selector, 8453));
        new MirroredNavFeed(admin, "Coinbase AAPL", address(0));
        vm.expectRevert(abi.encodeWithSelector(SandboxStockLockManager.SandboxOnly.selector, 8453));
        new SandboxStockLockManager(
            admin,
            IERC20(address(usdc)),
            ICollateralEscrow(address(escrow)),
            ICertaPool(address(pool)),
            IRiskManager(address(risk)),
            oracle,
            IFeeRouter(address(feeRouter)),
            params()
        );
        vm.chainId(84_532);
        new StandInB20Registry(admin);
    }

    function test_mirroredFeed_mirrorsTheMainnetInterface() public {
        assertEq(feed.decimals(), 8);
        assertEq(feed.description(), "Coinbase AAPL");
        (uint80 id, int256 answer,, uint256 at,) = feed.latestRoundData();
        assertEq(id, 1);
        assertEq(answer, 300e8);
        assertEq(at, block.timestamp);

        vm.startPrank(feeder);
        vm.expectRevert(
            abi.encodeWithSelector(MirroredNavFeed.UpdatedAtOutOfOrder.selector, at - 1, at)
        );
        feed.mirror(1, uint64(at - 1));
        vm.expectRevert(abi.encodeWithSelector(MirroredNavFeed.UpdatedAtInFuture.selector, at + 1));
        feed.mirror(1, uint64(at + 1));
        vm.expectRevert(MirroredNavFeed.NonPositiveAnswer.selector);
        feed.mirror(0, uint64(at));
        vm.stopPrank();

        vm.expectRevert(MirroredNavFeed.NoDataPresent.selector);
        feed.getRoundData(9);
        (uint256 m, bool paused) = registry.getOracleParams(address(aaplc));
        assertEq(m, MULT);
        assertFalse(paused);
        assertEq(aaplc.decimals(), 8);
    }
}
