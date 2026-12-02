// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ICertaPool} from "./interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "./interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "./interfaces/IFeeRouter.sol";
import {ILockManager} from "./interfaces/ILockManager.sol";
import {IOracleAdapter} from "./interfaces/IOracleAdapter.sol";
import {IRiskManager} from "./interfaces/IRiskManager.sol";
import {Roles} from "./libraries/Roles.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "./libraries/Types.sol";

/// @title LockManager
/// @notice Creates rate locks from quotes signed by the pricing engine, and cancels them
///         early from signed cancel quotes. Creating a lock takes the deposit, the fee and
///         any partner markup, reserves pool capital and records exposure in one
///         transaction, or nothing happens.
/// @dev Customers approve this contract for USDC (deposit + fee + partner markup, and any
///      cancel cost above the deposit). Settlement at maturity is done by the Settlement contract.
contract LockManager is ILockManager, AccessControl, EIP712 {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant WAD = 1e18;
    /// @notice Hard cap on `Params.maxMarkupBps`: a partner markup is never above 5%.
    uint256 internal constant MAX_MARKUP_BPS_LIMIT = 500;

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address customer,address receiver,bytes32 pairId,uint8 side,uint256 deliverAmount,uint256 receiveAmount,uint256 rate,uint256 fee,uint256 partnerMarkup,uint256 deposit,uint64 maturity,uint64 expiry,uint256 nonce,bytes32 partnerId)"
    );
    bytes32 public constant CANCEL_TYPEHASH =
        keccak256("CancelQuote(uint256 lockId,uint256 cost,uint64 expiry,uint256 nonce)");

    struct Params {
        uint64 minTenor;
        uint64 maxTenor;
        uint16 minDepositBps;
        uint16 maxDepositBps;
        uint16 reserveBps;
        uint16 maxFeeBps;
        uint16 maxQuoteDeviationBps;
        /// @notice Largest partner markup, as a share of the USDC notional (v1.1, ≤ 5%).
        uint16 maxMarkupBps;
    }

    struct Pair {
        address base;
        address quote;
        bool enabled;
    }

    IERC20 public immutable usdc;
    ICollateralEscrow public immutable escrow;
    ICertaPool public immutable pool;
    IRiskManager public immutable risk;
    IOracleAdapter public immutable oracle;
    IFeeRouter public immutable feeRouter;

    Params public params;
    mapping(bytes32 pairId => Pair) public pairs;
    mapping(address account => bool) public kybApproved;
    mapping(uint256 nonce => bool) public quoteNonceUsed;
    mapping(uint256 nonce => bool) public cancelNonceUsed;
    mapping(uint256 lockId => Lock) internal _locks;
    uint256 public nextLockId = 1;

    /// @dev The full lock terms are emitted as one tuple so the indexer can mirror them.
    ///      `partnerMarkup` (v1.1) is what the customer paid the partner on top of `fee`;
    ///      it is not part of the stored Lock.
    event LockCreated(
        uint256 indexed lockId,
        address indexed customer,
        bytes32 indexed pairId,
        Lock lock,
        uint256 fee,
        uint256 partnerMarkup,
        uint256 quoteNonce
    );
    event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded);
    event LockClosed(uint256 indexed lockId, LockStatus status);
    event KybSet(address indexed account, bool approved);
    event PairSet(bytes32 indexed pairId, address base, address quote, bool enabled);
    event ParamsSet(Params params);

    error NotCustomer();
    error NotKybApproved(address account);
    error QuoteExpired(uint64 expiry);
    error NonceUsed(uint256 nonce);
    error InvalidSignature();
    error PairDisabled(bytes32 pairId);
    error InvalidTenor(uint256 tenor);
    error InvalidAmounts();
    error AmountsDoNotMatchRate(uint256 expected, uint256 quoted);
    error DepositOutOfBounds(uint256 deposit, uint256 min, uint256 max);
    error FeeTooHigh(uint256 fee, uint256 max);
    error MarkupTooHigh(uint256 markup, uint256 max);
    /// @notice A markup needs a partner that is active in FeeRouter.
    error MarkupWithoutPartner();
    error RateOffOracle(uint256 rate, uint256 oracleMid);
    error LockNotActive(uint256 lockId);
    error LockMatured(uint256 lockId);
    error WrongLock();
    error InvalidStatus();
    error InvalidConfig();
    /// @notice The notional is so small that its pool reserve rounds to zero.
    error ReserveTooSmall(uint256 usdcNotional);

    constructor(
        address admin,
        IERC20 usdc_,
        ICollateralEscrow escrow_,
        ICertaPool pool_,
        IRiskManager risk_,
        IOracleAdapter oracle_,
        IFeeRouter feeRouter_,
        Params memory params_
    ) EIP712("Certa LockManager", "1") {
        usdc = usdc_;
        escrow = escrow_;
        pool = pool_;
        risk = risk_;
        oracle = oracle_;
        feeRouter = feeRouter_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setParams(params_);
    }

    // ---------------------------------------------------------------- customer actions

    function createLock(Quote calldata q, bytes calldata signature)
        external
        returns (uint256 lockId)
    {
        _checkQuote(q, signature);
        Pair memory pair = pairs[q.pairId];

        Lock memory l;
        l.customer = q.customer;
        l.receiver = q.receiver;
        l.pairId = q.pairId;
        l.side = q.side;
        l.status = LockStatus.Active;
        l.createdAt = uint64(block.timestamp);
        l.maturity = q.maturity;
        l.deliverAmount = q.deliverAmount;
        l.receiveAmount = q.receiveAmount;
        l.rate = q.rate;
        l.deposit = q.deposit;
        l.partnerId = q.partnerId;
        if (q.side == Side.SELL_BASE) {
            (l.deliverToken, l.receiveToken, l.usdcNotional) =
            (pair.base, pair.quote, q.deliverAmount);
        } else {
            (l.deliverToken, l.receiveToken, l.usdcNotional) =
            (pair.quote, pair.base, q.receiveAmount);
        }
        _checkEconomics(q, l.usdcNotional);
        l.reserve = (l.usdcNotional * params.reserveBps) / BPS;
        // A zero reserve could never be released, so the lock could never close.
        if (l.reserve == 0) revert ReserveTooSmall(l.usdcNotional);

        lockId = nextLockId++;
        quoteNonceUsed[q.nonce] = true;
        _locks[lockId] = l;

        risk.registerLock(l.customer, l.pairId, l.side, l.usdcNotional, l.reserve);
        usdc.safeTransferFrom(l.customer, address(escrow), l.deposit);
        escrow.recordDeposit(lockId, l.deposit);
        uint256 upfront = q.fee + q.partnerMarkup;
        if (upfront != 0) {
            usdc.safeTransferFrom(l.customer, address(feeRouter), upfront);
            feeRouter.distribute(lockId, q.fee, l.partnerId, q.partnerMarkup);
        }
        pool.reserve(lockId, l.reserve);

        emit LockCreated(lockId, l.customer, l.pairId, l, q.fee, q.partnerMarkup, q.nonce);
    }

    /// @notice Cancel before maturity at a cost signed by the pricing engine. The cost comes
    ///         out of the deposit first; any excess is pulled from the customer. It goes to
    ///         the pool, which bears the hedge unwind.
    function cancelLock(uint256 lockId, CancelQuote calldata c, bytes calldata signature) external {
        Lock storage l = _locks[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        if (msg.sender != l.customer) revert NotCustomer();
        if (block.timestamp >= l.maturity) revert LockMatured(lockId);
        if (c.lockId != lockId) revert WrongLock();
        if (block.timestamp > c.expiry) revert QuoteExpired(c.expiry);
        if (cancelNonceUsed[c.nonce]) revert NonceUsed(c.nonce);
        _requirePricer(hashCancelQuote(c), signature);
        cancelNonceUsed[c.nonce] = true;

        uint256 deposit = l.deposit;
        uint256 fromDeposit = c.cost < deposit ? c.cost : deposit;
        escrow.release(lockId, address(pool), fromDeposit);
        if (c.cost > deposit) usdc.safeTransferFrom(l.customer, address(pool), c.cost - deposit);
        uint256 refunded = deposit - fromDeposit;
        escrow.release(lockId, l.customer, refunded);

        _close(lockId, l, LockStatus.Cancelled);
        emit LockCancelled(lockId, c.cost, refunded);
    }

    // ---------------------------------------------------------------- Settlement hook

    /// @notice Called by Settlement after it has moved the tokens.
    function close(uint256 lockId, LockStatus status) external onlyRole(Roles.OPERATOR) {
        if (status != LockStatus.Settled && status != LockStatus.Defaulted) revert InvalidStatus();
        Lock storage l = _locks[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        _close(lockId, l, status);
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

    /// @notice v1 pairs have USDC as base, so every lock has a USDC leg to measure risk in.
    function setPair(bytes32 pairId, address quoteToken, bool enabled)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (quoteToken == address(0) || quoteToken == address(usdc)) {
            revert InvalidConfig();
        }
        pairs[pairId] = Pair(address(usdc), quoteToken, enabled);
        emit PairSet(pairId, address(usdc), quoteToken, enabled);
    }

    function setParams(Params calldata p) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setParams(p);
    }

    // ---------------------------------------------------------------- views

    function getLock(uint256 lockId) external view returns (Lock memory) {
        return _locks[lockId];
    }

    function hashQuote(Quote calldata q) public view returns (bytes32) {
        // Every field is a static 32-byte word, so encoding in two halves and concatenating
        // equals one abi.encode(QUOTE_TYPEHASH, q) (split only to stay under the stack limit).
        bytes memory head = abi.encode(
            QUOTE_TYPEHASH,
            q.customer,
            q.receiver,
            q.pairId,
            q.side,
            q.deliverAmount,
            q.receiveAmount
        );
        bytes memory tail = abi.encode(
            q.rate, q.fee, q.partnerMarkup, q.deposit, q.maturity, q.expiry, q.nonce, q.partnerId
        );
        return _hashTypedDataV4(keccak256(bytes.concat(head, tail)));
    }

    function hashCancelQuote(CancelQuote calldata c) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(CANCEL_TYPEHASH, c.lockId, c.cost, c.expiry, c.nonce))
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---------------------------------------------------------------- internal

    function _checkQuote(Quote calldata q, bytes calldata signature) internal view {
        if (msg.sender != q.customer) revert NotCustomer();
        if (!kybApproved[q.customer]) revert NotKybApproved(q.customer);
        if (block.timestamp > q.expiry) revert QuoteExpired(q.expiry);
        if (quoteNonceUsed[q.nonce]) revert NonceUsed(q.nonce);
        _requirePricer(hashQuote(q), signature);
        if (!pairs[q.pairId].enabled) revert PairDisabled(q.pairId);
        if (q.receiver == address(0) || q.deliverAmount == 0 || q.receiveAmount == 0 || q.rate == 0)
        {
            revert InvalidAmounts();
        }
        uint256 tenor = q.maturity > block.timestamp ? q.maturity - block.timestamp : 0;
        if (tenor < params.minTenor || tenor > params.maxTenor) revert InvalidTenor(tenor);
    }

    /// @dev Amounts must match the signed rate (to within one minor unit), the deposit, fee
    ///      and partner markup must be in bounds, a markup must go to an active partner, and
    ///      the rate must be near the oracle. The bounds protect against a compromised
    ///      pricing key.
    function _checkEconomics(Quote calldata q, uint256 usdcNotional) internal view {
        // rate = quote per base. SELL_BASE: receive (quote) = deliver (base) * rate.
        //                        BUY_BASE:  deliver (quote) = receive (base) * rate.
        (uint256 baseAmt, uint256 quoteAmt) = q.side == Side.SELL_BASE
            ? (q.deliverAmount, q.receiveAmount)
            : (q.receiveAmount, q.deliverAmount);
        uint256 expectedQuote = (baseAmt * q.rate) / WAD;
        uint256 diff =
            expectedQuote > quoteAmt ? expectedQuote - quoteAmt : quoteAmt - expectedQuote;
        if (diff > 1) revert AmountsDoNotMatchRate(expectedQuote, quoteAmt);

        Params memory p = params;
        // Rounded up (v1.2), so every lock carries a deposit: minDepositBps > 0 and notional > 0.
        uint256 minDeposit = Math.mulDiv(usdcNotional, p.minDepositBps, BPS, Math.Rounding.Ceil);
        uint256 maxDeposit = (usdcNotional * p.maxDepositBps) / BPS;
        if (q.deposit < minDeposit || q.deposit > maxDeposit) {
            revert DepositOutOfBounds(q.deposit, minDeposit, maxDeposit);
        }
        uint256 maxFee = (usdcNotional * p.maxFeeBps) / BPS;
        if (q.fee > maxFee) revert FeeTooHigh(q.fee, maxFee);
        uint256 maxMarkup = (usdcNotional * p.maxMarkupBps) / BPS;
        if (q.partnerMarkup > maxMarkup) revert MarkupTooHigh(q.partnerMarkup, maxMarkup);
        if (
            q.partnerMarkup != 0
                && (q.partnerId == bytes32(0) || !feeRouter.isActivePartner(q.partnerId))
        ) revert MarkupWithoutPartner();

        uint256 mid = oracle.price(q.pairId);
        uint256 dev = q.rate > mid ? q.rate - mid : mid - q.rate;
        if (dev * BPS > mid * p.maxQuoteDeviationBps) revert RateOffOracle(q.rate, mid);
    }

    function _requirePricer(bytes32 digest, bytes calldata signature) internal view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, signature);
        if (err != ECDSA.RecoverError.NoError || !hasRole(Roles.PRICER, signer)) {
            revert InvalidSignature();
        }
    }

    function _close(uint256 lockId, Lock storage l, LockStatus status) internal {
        l.status = status;
        pool.releaseReserve(lockId);
        risk.releaseLock(l.customer, l.pairId, l.side, l.usdcNotional);
        emit LockClosed(lockId, status);
    }

    function _setParams(Params memory p) internal {
        if (
            p.minTenor == 0 || p.maxTenor < p.minTenor || p.minDepositBps == 0
                || p.maxDepositBps < p.minDepositBps || p.maxDepositBps > BPS || p.reserveBps == 0
                || p.reserveBps > BPS || p.maxFeeBps > 1000 || p.maxQuoteDeviationBps == 0
                || p.maxQuoteDeviationBps > 2000 || p.maxMarkupBps > MAX_MARKUP_BPS_LIMIT
        ) revert InvalidConfig();
        params = p;
        emit ParamsSet(p);
    }
}
