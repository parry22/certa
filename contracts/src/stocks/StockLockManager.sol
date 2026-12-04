// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ICertaPool} from "../interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../interfaces/IFeeRouter.sol";
import {IRiskManager} from "../interfaces/IRiskManager.sol";
import {PullPayer} from "../libraries/PullPayer.sol";
import {Roles} from "../libraries/Roles.sol";
import {Side} from "../libraries/Types.sol";
import {B20NavOracle} from "./B20NavOracle.sol";
import {
    Direction,
    Product,
    StockLock,
    StockLockStatus,
    StockQuote,
    StockSettlement
} from "./StockTypes.sol";

/// @title StockLockManager
/// @notice Certa Stock Locks: lock the price of a stock for a future date, cash-settled in
///         USDC against the Chainlink "Base Tokenized Equities (Coinbase B20)" NAV feed.
///         Each lock is an ERC-721 token. Whoever holds it at maturity receives the
///         settlement and the deposit, and pays any shortfall.
/// @dev One payoff serves every product. Per whole B20 token, with S the settlement NAV and
///      [L, U] the strikes:  long  = S - clamp(S, L, U),  short = clamp(S, L, U) - S.
///      A forward (and an earnings lock) has L == U, so long = S - K. A collar has L < U:
///      a long collar is long a call at U and short a put at L (the buyer pays between L and
///      U); a short collar is the reverse (the seller receives between L and U).
///
///      Creating a lock takes the deposit, the fee and any partner markup, reserves pool
///      capital and records exposure in one transaction (the FX LockManager's flow). At
///      maturity the holder (or a keeper) settles at the first NAV published at or after
///      maturity: a gain is paid from the settlement float with the deposit returned; a
///      loss comes out of the deposit first and any excess is pulled from the holder.
///      If the holder owes more than the deposit and does not pay within the grace, a
///      keeper seizes the deposit for the float. Settlement is refused while the B20 oracle
///      is paused for a corporate action.
///
///      Not a security, not a share: a lock carries no shareholder rights. Customers are
///      KYB-approved by COMPLIANCE, which the operator only does for non-US customers.
contract StockLockManager is ERC721, AccessControl, EIP712, PullPayer {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    /// @dev quantity (8 decimals) × NAV (18 decimals) / 1e20 = USDC (6 decimals).
    uint256 internal constant TO_USDC = 1e20;
    uint256 internal constant MAX_MARKUP_BPS_LIMIT = 500;

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "StockQuote(address customer,bytes32 stockId,uint8 product,uint8 direction,uint256 quantity,uint256 lowerStrike,uint256 upperStrike,uint256 deposit,uint256 fee,uint256 partnerMarkup,bytes32 partnerId,uint64 eventTime,uint64 maturity,uint64 expiry,uint256 nonce)"
    );

    struct Params {
        uint64 minTenor;
        uint64 maxTenor;
        uint64 gracePeriod;
        uint16 minDepositBps;
        uint16 maxDepositBps;
        uint16 reserveBps;
        uint16 maxFeeBps;
        /// @notice Largest gap between a forward strike and the NAV at creation.
        uint16 maxQuoteDeviationBps;
        /// @notice Largest distance of a collar strike from the NAV at creation.
        uint16 maxCollarBandBps;
        uint16 maxMarkupBps;
    }

    IERC20 public immutable usdc;
    ICollateralEscrow public immutable escrow;
    ICertaPool public immutable pool;
    IRiskManager public immutable risk;
    B20NavOracle public immutable oracle;
    IFeeRouter public immutable feeRouter;

    Params public params;
    /// @notice While true (the default), a lock can only be transferred to a KYB-approved
    ///         account, so the holder who is paid at maturity is always an approved one.
    bool public transfersRestricted = true;
    string internal _baseTokenURI;
    mapping(bytes32 stockId => bool) public stockEnabled;
    mapping(address account => bool) public kybApproved;
    mapping(uint256 nonce => bool) public quoteNonceUsed;
    mapping(uint256 lockId => StockLock) internal _locks;
    mapping(uint256 lockId => StockSettlement) internal _settlements;
    uint256 public nextLockId = 1;

    event LockCreated(
        uint256 indexed lockId,
        address indexed creator,
        bytes32 indexed stockId,
        StockLock lock,
        uint256 fee,
        uint256 partnerMarkup,
        uint256 nonce
    );
    event LockSettled(
        uint256 indexed lockId,
        address indexed holder,
        uint256 nav,
        uint256 multiplier,
        int256 pnl,
        uint256 navUpdatedAt
    );
    /// @notice The float was short when a gain was due; `amount` is owed to `holder`.
    event PayoutOwed(uint256 indexed lockId, address indexed holder, uint256 amount);
    event LockDefaulted(uint256 indexed lockId, address indexed holder, uint256 depositSeized);
    event KybSet(address indexed account, bool approved);
    event StockEnabled(bytes32 indexed stockId, bool enabled);
    event ParamsSet(Params params);
    event TransfersRestrictedSet(bool restricted);
    event BaseURISet(string baseURI);
    event FloatFunded(address indexed from, uint256 amount);
    event FloatWithdrawn(address indexed to, uint256 amount);

    error NotCustomer();
    error NotKybApproved(address account);
    error QuoteExpired(uint64 expiry);
    error NonceUsed(uint256 nonce);
    error InvalidSignature();
    error StockDisabled(bytes32 stockId);
    error InvalidTenor(uint256 tenor);
    error InvalidAmounts();
    error InvalidStrikes();
    error InvalidEventTime(uint64 eventTime);
    error StrikeOffOracle(uint256 strike, uint256 nav);
    error DepositOutOfBounds(uint256 deposit, uint256 min, uint256 max);
    error FeeTooHigh(uint256 fee, uint256 max);
    error MarkupTooHigh(uint256 markup, uint256 max);
    error MarkupWithoutPartner();
    error ReserveTooSmall(uint256 usdcNotional);
    error LockNotActive(uint256 lockId);
    error NotMatured(uint64 maturity);
    error NotHolderOrKeeper();
    error GraceNotElapsed(uint256 defaultableAt);
    error DepositCoversLoss();
    error InsufficientFloat(uint256 needed, uint256 available);
    error InvalidConfig();

    constructor(
        address admin,
        IERC20 usdc_,
        ICollateralEscrow escrow_,
        ICertaPool pool_,
        IRiskManager risk_,
        B20NavOracle oracle_,
        IFeeRouter feeRouter_,
        Params memory params_
    ) ERC721("Certa Stock Lock", "CSL") EIP712("Certa StockLockManager", "1") {
        if (
            address(usdc_) == address(0) || address(escrow_) == address(0)
                || address(pool_) == address(0) || address(risk_) == address(0)
                || address(oracle_) == address(0) || address(feeRouter_) == address(0)
        ) revert InvalidConfig();
        usdc = usdc_;
        escrow = escrow_;
        pool = pool_;
        risk = risk_;
        oracle = oracle_;
        feeRouter = feeRouter_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setParams(params_);
    }

    // ---------------------------------------------------------------- create

    /// @notice Create a lock from a quote signed by the pricing engine, and mint its NFT to
    ///         the customer. Takes the deposit, fee and partner markup in USDC.
    function createLock(StockQuote calldata q, bytes calldata signature)
        external
        returns (uint256 lockId)
    {
        _checkQuote(q, signature);
        (uint256 nav,, uint256 multiplier) = oracle.latestNav(q.stockId);
        uint256 notional = (q.quantity * nav) / TO_USDC;
        _checkEconomics(q, nav, notional);

        StockLock memory l;
        l.creator = q.customer;
        l.stockId = q.stockId;
        l.product = q.product;
        l.direction = q.direction;
        l.status = StockLockStatus.Active;
        l.createdAt = uint64(block.timestamp);
        l.eventTime = q.eventTime;
        l.maturity = q.maturity;
        l.grace = params.gracePeriod;
        l.quantity = q.quantity;
        l.lowerStrike = q.lowerStrike;
        l.upperStrike = q.upperStrike;
        l.multiplierAtLock = multiplier;
        l.usdcNotional = notional;
        l.deposit = q.deposit;
        l.reserve = (notional * params.reserveBps) / BPS;
        l.partnerId = q.partnerId;
        // A zero reserve could never be released, so the lock could never close.
        if (l.reserve == 0) revert ReserveTooSmall(notional);

        lockId = nextLockId++;
        quoteNonceUsed[q.nonce] = true;
        _locks[lockId] = l;

        risk.registerLock(l.creator, l.stockId, _side(l.direction), notional, l.reserve);
        usdc.safeTransferFrom(l.creator, address(escrow), l.deposit);
        escrow.recordDeposit(lockId, l.deposit);
        uint256 upfront = q.fee + q.partnerMarkup;
        if (upfront != 0) {
            usdc.safeTransferFrom(l.creator, address(feeRouter), upfront);
            feeRouter.distribute(lockId, q.fee, l.partnerId, q.partnerMarkup);
        }
        pool.reserve(lockId, l.reserve);
        _mint(l.creator, lockId);

        emit LockCreated(lockId, l.creator, l.stockId, l, q.fee, q.partnerMarkup, q.nonce);
    }

    // ---------------------------------------------------------------- settle

    /// @notice Settle a matured lock at the first NAV published at or after maturity
    ///         (`roundId`). Callable by the holder or a keeper. A loss beyond the deposit is
    ///         pulled from the holder, who must have approved this contract for USDC.
    function settle(uint256 lockId, uint80 roundId) external {
        StockLock storage l = _active(lockId);
        if (block.timestamp < l.maturity) revert NotMatured(l.maturity);
        address holder = _ownerOf(lockId);
        if (msg.sender != holder && !hasRole(Roles.KEEPER, msg.sender)) {
            revert NotHolderOrKeeper();
        }
        int256 pnl = _record(lockId, l, roundId);
        uint256 deposit = l.deposit;

        if (pnl >= 0) {
            // casting is safe: pnl is not negative.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 gain = uint256(pnl);
            if (floatAvailable() >= gain) {
                _pay(usdc, holder, gain);
            } else {
                _defer(usdc, holder, gain);
                emit PayoutOwed(lockId, holder, gain);
            }
            escrow.release(lockId, holder, deposit);
        } else {
            // casting is safe: pnl is negative, so -pnl is positive.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 loss = uint256(-pnl);
            uint256 fromDeposit = loss < deposit ? loss : deposit;
            escrow.release(lockId, address(this), fromDeposit);
            escrow.release(lockId, holder, deposit - fromDeposit);
            if (loss > deposit) usdc.safeTransferFrom(holder, address(this), loss - deposit);
        }

        _close(lockId, l, StockLockStatus.Settled);
        StockSettlement memory s = _settlements[lockId];
        emit LockSettled(lockId, holder, s.nav, s.multiplier, pnl, s.navUpdatedAt);
    }

    /// @notice After maturity + grace, if the holder owes more than the deposit and has not
    ///         settled, seize the whole deposit for the float.
    function settleDefault(uint256 lockId, uint80 roundId) external onlyRole(Roles.KEEPER) {
        StockLock storage l = _active(lockId);
        uint256 at = defaultableAt(lockId);
        if (block.timestamp < at) revert GraceNotElapsed(at);
        int256 pnl = _record(lockId, l, roundId);
        // casting is safe: compared only when pnl is negative.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (pnl >= 0 || uint256(-pnl) <= l.deposit) revert DepositCoversLoss();

        address holder = _ownerOf(lockId);
        escrow.release(lockId, address(this), l.deposit);
        _close(lockId, l, StockLockStatus.Defaulted);
        emit LockDefaulted(lockId, holder, l.deposit);
    }

    // ---------------------------------------------------------------- views

    /// @notice USDC per lock at a given settlement NAV (18 decimals): positive is a gain for
    ///         the holder, negative a loss.
    function payoff(uint256 lockId, uint256 nav) public view returns (int256) {
        StockLock storage l = _locks[lockId];
        return _payoff(l.direction, l.quantity, l.lowerStrike, l.upperStrike, nav);
    }

    function getLock(uint256 lockId) external view returns (StockLock memory) {
        return _locks[lockId];
    }

    function getSettlement(uint256 lockId) external view returns (StockSettlement memory) {
        return _settlements[lockId];
    }

    function defaultableAt(uint256 lockId) public view returns (uint256) {
        StockLock storage l = _locks[lockId];
        uint64 grace = l.grace > params.gracePeriod ? l.grace : params.gracePeriod;
        return uint256(l.maturity) + grace;
    }

    /// @notice Settlement float not owed to anyone as a deferred payment.
    function floatAvailable() public view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        uint256 owed = totalClaimable[address(usdc)];
        return balance > owed ? balance - owed : 0;
    }

    function hashQuote(StockQuote calldata q) public view returns (bytes32) {
        // Every field is a static 32-byte word, so encoding in two halves and concatenating
        // equals one abi.encode(QUOTE_TYPEHASH, q) (split only to stay under the stack limit).
        bytes memory head = abi.encode(
            QUOTE_TYPEHASH,
            q.customer,
            q.stockId,
            q.product,
            q.direction,
            q.quantity,
            q.lowerStrike,
            q.upperStrike
        );
        bytes memory tail = abi.encode(
            q.deposit,
            q.fee,
            q.partnerMarkup,
            q.partnerId,
            q.eventTime,
            q.maturity,
            q.expiry,
            q.nonce
        );
        return _hashTypedDataV4(keccak256(bytes.concat(head, tail)));
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    // ---------------------------------------------------------------- float

    function fundFloat(uint256 amount) external {
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit FloatFunded(msg.sender, amount);
    }

    function withdrawFloat(uint256 amount, address to) external onlyRole(Roles.TREASURY) {
        uint256 available = floatAvailable();
        if (amount > available) revert InsufficientFloat(amount, available);
        usdc.safeTransfer(to, amount);
        emit FloatWithdrawn(to, amount);
    }

    // ---------------------------------------------------------------- admin

    function setKyb(address[] calldata accounts, bool approved)
        external
        onlyRole(Roles.COMPLIANCE)
    {
        for (uint256 i; i < accounts.length; ++i) {
            kybApproved[accounts[i]] = approved;
            emit KybSet(accounts[i], approved);
        }
    }

    function setStock(bytes32 stockId, bool enabled) external onlyRole(DEFAULT_ADMIN_ROLE) {
        stockEnabled[stockId] = enabled;
        emit StockEnabled(stockId, enabled);
    }

    function setParams(Params calldata p) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setParams(p);
    }

    function setTransfersRestricted(bool restricted) external onlyRole(DEFAULT_ADMIN_ROLE) {
        transfersRestricted = restricted;
        emit TransfersRestrictedSet(restricted);
    }

    function setBaseURI(string calldata baseURI) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _baseTokenURI = baseURI;
        emit BaseURISet(baseURI);
    }

    // ---------------------------------------------------------------- internal

    function _checkQuote(StockQuote calldata q, bytes calldata signature) internal view {
        if (msg.sender != q.customer) revert NotCustomer();
        if (!kybApproved[q.customer]) revert NotKybApproved(q.customer);
        if (block.timestamp > q.expiry) revert QuoteExpired(q.expiry);
        if (quoteNonceUsed[q.nonce]) revert NonceUsed(q.nonce);
        (address signer, ECDSA.RecoverError err,) =
            ECDSA.tryRecoverCalldata(hashQuote(q), signature);
        if (err != ECDSA.RecoverError.NoError || !hasRole(Roles.PRICER, signer)) {
            revert InvalidSignature();
        }
        if (!stockEnabled[q.stockId]) revert StockDisabled(q.stockId);
        if (q.quantity == 0) revert InvalidAmounts();
        uint256 tenor = q.maturity > block.timestamp ? q.maturity - block.timestamp : 0;
        if (tenor < params.minTenor || tenor > params.maxTenor) revert InvalidTenor(tenor);
        if (q.product == Product.EarningsLock) {
            if (q.eventTime <= block.timestamp || q.eventTime >= q.maturity) {
                revert InvalidEventTime(q.eventTime);
            }
        } else if (q.eventTime != 0) {
            revert InvalidEventTime(q.eventTime);
        }
    }

    /// @dev Strikes must sit near the NAV, and the deposit, fee and markup in bounds: the
    ///      bounds protect against a compromised pricing key.
    function _checkEconomics(StockQuote calldata q, uint256 nav, uint256 notional) internal view {
        Params memory p = params;
        // A forward locks one price, a collar a band; an earnings lock may be either.
        bool band = q.lowerStrike != q.upperStrike;
        if (
            q.lowerStrike == 0 || q.lowerStrike > q.upperStrike
                || (q.product == Product.Forward && band) || (q.product == Product.Collar && !band)
        ) revert InvalidStrikes();
        if (band) {
            if (q.lowerStrike * BPS < nav * (BPS - p.maxCollarBandBps)) {
                revert StrikeOffOracle(q.lowerStrike, nav);
            }
            if (q.upperStrike * BPS > nav * (BPS + p.maxCollarBandBps)) {
                revert StrikeOffOracle(q.upperStrike, nav);
            }
        } else {
            uint256 dev = q.lowerStrike > nav ? q.lowerStrike - nav : nav - q.lowerStrike;
            if (dev * BPS > nav * p.maxQuoteDeviationBps) {
                revert StrikeOffOracle(q.lowerStrike, nav);
            }
        }

        // Rounded up, so every lock carries a deposit.
        uint256 minDeposit = Math.mulDiv(notional, p.minDepositBps, BPS, Math.Rounding.Ceil);
        uint256 maxDeposit = (notional * p.maxDepositBps) / BPS;
        if (q.deposit < minDeposit || q.deposit > maxDeposit || q.deposit == 0) {
            revert DepositOutOfBounds(q.deposit, minDeposit, maxDeposit);
        }
        uint256 maxFee = (notional * p.maxFeeBps) / BPS;
        if (q.fee > maxFee) revert FeeTooHigh(q.fee, maxFee);
        uint256 maxMarkup = (notional * p.maxMarkupBps) / BPS;
        if (q.partnerMarkup > maxMarkup) revert MarkupTooHigh(q.partnerMarkup, maxMarkup);
        if (
            q.partnerMarkup != 0
                && (q.partnerId == bytes32(0) || !feeRouter.isActivePartner(q.partnerId))
        ) revert MarkupWithoutPartner();
    }

    function _active(uint256 lockId) internal view returns (StockLock storage l) {
        l = _locks[lockId];
        if (l.status != StockLockStatus.Active) revert LockNotActive(lockId);
    }

    /// @dev Reads the settlement NAV and records the outcome. The oracle refuses a paused
    ///      feed and any round but the first at or after maturity.
    function _record(uint256 lockId, StockLock storage l, uint80 roundId)
        internal
        returns (int256 pnl)
    {
        (uint256 nav, uint256 updatedAt, uint256 multiplier) =
            oracle.settlementNav(l.stockId, roundId, l.maturity);
        pnl = _payoff(l.direction, l.quantity, l.lowerStrike, l.upperStrike, nav);
        // casting is safe: block timestamps fit in uint64.
        // forge-lint: disable-next-line(unsafe-typecast)
        _settlements[lockId] = StockSettlement(nav, multiplier, uint64(updatedAt), pnl);
    }

    function _payoff(Direction d, uint256 quantity, uint256 lower, uint256 upper, uint256 nav)
        internal
        pure
        returns (int256)
    {
        uint256 clamped = nav < lower ? lower : nav > upper ? upper : nav;
        // Long gains when nav is above the band: nav - clamped >= 0, else loses clamped - nav.
        bool longGains = nav >= clamped;
        uint256 diff = longGains ? nav - clamped : clamped - nav;
        bool holderGains = (d == Direction.Long) == longGains;
        // A gain rounds down and a loss rounds up, so rounding never favours the holder.
        uint256 usdcAmt = holderGains
            ? (quantity * diff) / TO_USDC
            : Math.mulDiv(quantity, diff, TO_USDC, Math.Rounding.Ceil);
        // casting is safe: quantity × NAV is bounded by the risk limits, far below 2^255.
        // forge-lint: disable-next-line(unsafe-typecast)
        return holderGains ? int256(usdcAmt) : -int256(usdcAmt);
    }

    function _close(uint256 lockId, StockLock storage l, StockLockStatus status) internal {
        l.status = status;
        pool.releaseReserve(lockId);
        risk.releaseLock(l.creator, l.stockId, _side(l.direction), l.usdcNotional);
    }

    /// @dev RiskManager nets exposure per stock: long locks offset short ones.
    function _side(Direction d) internal pure returns (Side) {
        return d == Direction.Long ? Side.BUY_BASE : Side.SELL_BASE;
    }

    /// @dev Transfers (not mints or burns) go only to KYB-approved accounts while restricted.
    function _update(address to, uint256 tokenId, address auth)
        internal
        override
        returns (address)
    {
        address from = super._update(to, tokenId, auth);
        if (from != address(0) && to != address(0) && transfersRestricted && !kybApproved[to]) {
            revert NotKybApproved(to);
        }
        return from;
    }

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function _setParams(Params memory p) internal {
        if (
            p.minTenor == 0 || p.maxTenor < p.minTenor || p.gracePeriod == 0
                || p.gracePeriod > 30 days || p.minDepositBps == 0
                || p.maxDepositBps < p.minDepositBps || p.maxDepositBps > BPS || p.reserveBps == 0
                || p.reserveBps > BPS || p.maxFeeBps > 1000 || p.maxQuoteDeviationBps == 0
                || p.maxQuoteDeviationBps > 2000 || p.maxCollarBandBps == 0
                || p.maxCollarBandBps >= BPS || p.maxMarkupBps > MAX_MARKUP_BPS_LIMIT
        ) revert InvalidConfig();
        params = p;
        emit ParamsSet(p);
    }
}
