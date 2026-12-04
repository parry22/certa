// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ICertaPool} from "./interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "./interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "./interfaces/IFeeRouter.sol";
import {IOracleAdapter} from "./interfaces/IOracleAdapter.sol";
import {IRiskManager} from "./interfaces/IRiskManager.sol";
import {IWindowLockManager} from "./interfaces/IWindowLockManager.sol";
import {Roles} from "./libraries/Roles.sol";
import {CancelQuote, Lock, LockStatus, Side} from "./libraries/Types.sol";
import {Drawdown, Window, WindowQuote} from "./libraries/WindowTypes.sol";

/// @notice What WindowLockManager reads from the LockManager it sits beside: one KYB list,
///         one set of pairs and bounds, one pricing key, one set of contracts.
interface ILockManagerConfig {
    function params()
        external
        view
        returns (
            uint64 minTenor,
            uint64 maxTenor,
            uint16 minDepositBps,
            uint16 maxDepositBps,
            uint16 reserveBps,
            uint16 maxFeeBps,
            uint16 maxQuoteDeviationBps,
            uint16 maxMarkupBps
        );
    function pairs(bytes32 pairId) external view returns (address base, address quote, bool enabled);
    function kybApproved(address account) external view returns (bool);
    function usdc() external view returns (IERC20);
    function escrow() external view returns (ICollateralEscrow);
    function pool() external view returns (ICertaPool);
    function risk() external view returns (IRiskManager);
    function oracle() external view returns (IOracleAdapter);
    function feeRouter() external view returns (IFeeRouter);
}

/// @title WindowLockManager
/// @notice Window locks (flexible forwards, roadmap #18; 2026-12-04). A window lock fixes a
///         rate for a notional, like a regular lock, plus a window [windowStart, maturity).
///         Inside the window the customer may draw down part of the notional at the locked
///         rate any number of times (WindowSettlement.drawdown); what remains settles at
///         maturity through WindowSettlement.settle, or defaults after the grace, exactly as a
///         regular lock does. Each drawdown returns its share of the deposit, shrinks the pool
///         reserve and the risk exposure to what is still open.
/// @dev A separate contract beside LockManager, so that no deployed contract changes:
///      - LockManager's storage, bytecode and quote type stay as they are, and the regular
///        lock path is untouched. KYB, pairs, bounds and the PRICER key are read from it, so
///        there is still one list of each.
///      - Lock ids start at ID_OFFSET + 1, so they never collide with LockManager's (which
///        count up from 1) in CollateralEscrow, CertaPool and FeeRouter, which key by lock id.
///      - It needs OPERATOR on CertaPool, RiskManager, CollateralEscrow and FeeRouter, like
///        LockManager; WindowSettlement holds OPERATOR here.
///      `getLock` always returns what is still to settle (amounts, deposit, reserve), so
///      WindowSettlement's inherited `settle` and `settleDefault` act on the remainder only.
contract WindowLockManager is IWindowLockManager, AccessControl, EIP712 {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant WAD = 1e18;
    /// @notice Window lock ids are ID_OFFSET + 1, + 2, ...: LockManager's ids never get here.
    uint256 public constant ID_OFFSET = 1_000_000_000_000;

    bytes32 public constant WINDOW_QUOTE_TYPEHASH = keccak256(
        "WindowQuote(address customer,address receiver,bytes32 pairId,uint8 side,uint256 deliverAmount,uint256 receiveAmount,uint256 rate,uint256 fee,uint256 partnerMarkup,uint256 deposit,uint64 windowStart,uint64 maturity,uint64 expiry,uint256 nonce,bytes32 partnerId)"
    );
    bytes32 public constant CANCEL_TYPEHASH =
        keccak256("CancelQuote(uint256 lockId,uint256 cost,uint64 expiry,uint256 nonce)");

    ILockManagerConfig public immutable lockManager;
    IERC20 public immutable usdc;
    ICollateralEscrow public immutable escrow;
    ICertaPool public immutable pool;
    IRiskManager public immutable risk;
    IOracleAdapter public immutable oracle;
    IFeeRouter public immutable feeRouter;

    mapping(uint256 nonce => bool) public quoteNonceUsed;
    mapping(uint256 nonce => bool) public cancelNonceUsed;
    mapping(uint256 lockId => Lock) internal _locks;
    mapping(uint256 lockId => Window) internal _windows;
    uint256 public nextLockId = ID_OFFSET + 1;

    /// @dev The same event (and tuple) as LockManager's, so one indexer handler mirrors both.
    ///      The lock carries the full notional at creation; LockWindow follows it.
    event LockCreated(
        uint256 indexed lockId,
        address indexed customer,
        bytes32 indexed pairId,
        Lock lock,
        uint256 fee,
        uint256 partnerMarkup,
        uint256 quoteNonce
    );
    /// @notice The lock just created is a window lock: draw down from `windowStart`.
    event LockWindow(uint256 indexed lockId, uint64 windowStart);
    /// @notice Part of the lock settled early. Amounts are what moved in this drawdown;
    ///         `reserve` is the pool reserve left for the remainder (0 once fully drawn).
    event LockDrawdown(
        uint256 indexed lockId,
        uint256 usdcAmount,
        uint256 deliverAmount,
        uint256 receiveAmount,
        uint256 depositReleased,
        uint256 reserve
    );
    event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded);
    event LockClosed(uint256 indexed lockId, LockStatus status);

    error NotCustomer();
    error NotKybApproved(address account);
    error QuoteExpired(uint64 expiry);
    error NonceUsed(uint256 nonce);
    error InvalidSignature();
    error PairDisabled(bytes32 pairId);
    error InvalidTenor(uint256 tenor);
    error InvalidWindow(uint64 windowStart, uint64 maturity);
    error InvalidAmounts();
    error AmountsDoNotMatchRate(uint256 expected, uint256 quoted);
    error DepositOutOfBounds(uint256 deposit, uint256 min, uint256 max);
    error FeeTooHigh(uint256 fee, uint256 max);
    error MarkupTooHigh(uint256 markup, uint256 max);
    error MarkupWithoutPartner();
    error RateOffOracle(uint256 rate, uint256 oracleMid);
    error LockNotActive(uint256 lockId);
    error LockMatured(uint256 lockId);
    error WindowNotOpen(uint64 windowStart);
    /// @notice A drawdown of zero, or of more than is left to settle.
    error InvalidDrawdown(uint256 usdcAmount, uint256 remaining);
    /// @notice A partial drawdown so small that one of its legs rounds to zero.
    error DrawdownTooSmall(uint256 usdcAmount);
    error WrongLock();
    error InvalidStatus();
    error ReserveTooSmall(uint256 usdcNotional);

    constructor(address admin, ILockManagerConfig lockManager_)
        EIP712("Certa WindowLockManager", "1")
    {
        lockManager = lockManager_;
        usdc = lockManager_.usdc();
        escrow = lockManager_.escrow();
        pool = lockManager_.pool();
        risk = lockManager_.risk();
        oracle = lockManager_.oracle();
        feeRouter = lockManager_.feeRouter();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ---------------------------------------------------------------- customer actions

    /// @notice Create a window lock from a quote signed by the pricing engine. The deposit,
    ///         fee and markup are on the full notional, and every risk limit applies to it.
    function createLock(WindowQuote calldata q, bytes calldata signature)
        external
        returns (uint256 lockId)
    {
        uint16 reserveBps = _checkQuote(q, signature);
        (address base, address quoteToken,) = lockManager.pairs(q.pairId);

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
            (l.deliverToken, l.receiveToken, l.usdcNotional) = (base, quoteToken, q.deliverAmount);
        } else {
            (l.deliverToken, l.receiveToken, l.usdcNotional) = (quoteToken, base, q.receiveAmount);
        }
        _checkEconomics(q, l.usdcNotional);
        l.reserve = (l.usdcNotional * reserveBps) / BPS;
        if (l.reserve == 0) revert ReserveTooSmall(l.usdcNotional);

        lockId = nextLockId++;
        quoteNonceUsed[q.nonce] = true;
        _locks[lockId] = l;
        _windows[lockId] = Window({
            windowStart: q.windowStart,
            drawdowns: 0,
            usdcNotional: l.usdcNotional,
            deliverAmount: l.deliverAmount,
            receiveAmount: l.receiveAmount,
            deposit: l.deposit,
            reserve: l.reserve,
            drawnUsdc: 0
        });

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
        emit LockWindow(lockId, q.windowStart);
    }

    /// @notice Cancel what remains before maturity at a cost signed by the pricing engine,
    ///         priced on the remainder. As LockManager.cancelLock: the cost comes out of the
    ///         remaining deposit first, any excess is pulled from the customer, all to the pool.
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

    // ---------------------------------------------------------------- WindowSettlement hooks

    /// @notice Book a drawdown of `usdcAmount` of the USDC leg, inside the window. Called by
    ///         WindowSettlement, which checks the caller is the customer and then moves the
    ///         delivery and the payout. Returns the deposit share to the customer, releases
    ///         that much exposure and shrinks the pool reserve to the remainder's.
    /// @dev The other leg is the USDC amount at the locked rate, rounded against the
    ///      customer (down when they receive it, up when they deliver it), and never more than
    ///      what remains of it. A drawdown of everything left takes exactly the remainder, so
    ///      the drawdowns and the final settlement always add up to the quoted amounts.
    function recordDrawdown(uint256 lockId, uint256 usdcAmount)
        external
        onlyRole(Roles.OPERATOR)
        returns (Drawdown memory d)
    {
        Lock storage l = _locks[lockId];
        Window storage w = _windows[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        if (block.timestamp < w.windowStart) revert WindowNotOpen(w.windowStart);
        if (block.timestamp >= l.maturity) revert LockMatured(lockId);
        uint256 remaining = l.usdcNotional;
        if (usdcAmount == 0 || usdcAmount > remaining) {
            revert InvalidDrawdown(usdcAmount, remaining);
        }

        d.usdcAmount = usdcAmount;
        if (usdcAmount == remaining) {
            (d.deliverAmount, d.receiveAmount, d.depositReleased) =
            (l.deliverAmount, l.receiveAmount, l.deposit);
        } else {
            if (l.side == Side.SELL_BASE) {
                d.deliverAmount = usdcAmount;
                d.receiveAmount = Math.min(Math.mulDiv(usdcAmount, l.rate, WAD), l.receiveAmount);
            } else {
                d.receiveAmount = usdcAmount;
                d.deliverAmount = Math.min(
                    Math.mulDiv(usdcAmount, l.rate, WAD, Math.Rounding.Ceil), l.deliverAmount
                );
            }
            if (d.deliverAmount == 0 || d.receiveAmount == 0) revert DrawdownTooSmall(usdcAmount);
            d.depositReleased = Math.mulDiv(l.deposit, usdcAmount, remaining);
        }

        l.usdcNotional = remaining - usdcAmount;
        l.deliverAmount -= d.deliverAmount;
        l.receiveAmount -= d.receiveAmount;
        l.deposit -= d.depositReleased;
        w.drawnUsdc += usdcAmount;
        w.drawdowns += 1;

        if (d.depositReleased != 0) escrow.release(lockId, l.customer, d.depositReleased);
        risk.releaseLock(l.customer, l.pairId, l.side, usdcAmount);
        if (l.usdcNotional == 0) {
            // Fully drawn: the lock is settled, through its drawdowns.
            l.status = LockStatus.Settled;
            l.reserve = 0;
            pool.releaseReserve(lockId);
            emit LockDrawdown(
                lockId, usdcAmount, d.deliverAmount, d.receiveAmount, d.depositReleased, 0
            );
            emit LockClosed(lockId, LockStatus.Settled);
        } else {
            _shrinkReserve(lockId, l, w);
            emit LockDrawdown(
                lockId, usdcAmount, d.deliverAmount, d.receiveAmount, d.depositReleased, l.reserve
            );
        }
    }

    /// @notice Called by WindowSettlement after it has settled the remainder or seized it.
    function close(uint256 lockId, LockStatus status) external onlyRole(Roles.OPERATOR) {
        if (status != LockStatus.Settled && status != LockStatus.Defaulted) revert InvalidStatus();
        Lock storage l = _locks[lockId];
        if (l.status != LockStatus.Active) revert LockNotActive(lockId);
        _close(lockId, l, status);
    }

    // ---------------------------------------------------------------- views

    /// @notice What is still to settle: amounts, deposit and reserve shrink with each drawdown.
    function getLock(uint256 lockId) external view returns (Lock memory) {
        return _locks[lockId];
    }

    /// @notice The window and the terms at creation.
    function getWindow(uint256 lockId) external view returns (Window memory) {
        return _windows[lockId];
    }

    function hashQuote(WindowQuote calldata q) public view returns (bytes32) {
        // Every field is a static 32-byte word, so the two halves concatenated equal one
        // abi.encode(WINDOW_QUOTE_TYPEHASH, q...) (split only to stay under the stack limit).
        bytes memory head = abi.encode(
            WINDOW_QUOTE_TYPEHASH,
            q.customer,
            q.receiver,
            q.pairId,
            q.side,
            q.deliverAmount,
            q.receiveAmount,
            q.rate
        );
        bytes memory tail = abi.encode(
            q.fee,
            q.partnerMarkup,
            q.deposit,
            q.windowStart,
            q.maturity,
            q.expiry,
            q.nonce,
            q.partnerId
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

    /// @return reserveBps LockManager's pool reserve, read with the other bounds.
    function _checkQuote(WindowQuote calldata q, bytes calldata signature)
        internal
        view
        returns (uint16 reserveBps)
    {
        if (msg.sender != q.customer) revert NotCustomer();
        if (!lockManager.kybApproved(q.customer)) revert NotKybApproved(q.customer);
        if (block.timestamp > q.expiry) revert QuoteExpired(q.expiry);
        if (quoteNonceUsed[q.nonce]) revert NonceUsed(q.nonce);
        _requirePricer(hashQuote(q), signature);
        (,, bool enabled) = lockManager.pairs(q.pairId);
        if (!enabled) revert PairDisabled(q.pairId);
        if (q.receiver == address(0) || q.deliverAmount == 0 || q.receiveAmount == 0 || q.rate == 0)
        {
            revert InvalidAmounts();
        }
        uint64 minTenor;
        uint64 maxTenor;
        (minTenor, maxTenor,,, reserveBps,,,) = lockManager.params();
        uint256 tenor = q.maturity > block.timestamp ? q.maturity - block.timestamp : 0;
        if (tenor < minTenor || tenor > maxTenor) revert InvalidTenor(tenor);
        // The window may already be open (windowStart at or before now); it must end later.
        if (q.windowStart >= q.maturity) revert InvalidWindow(q.windowStart, q.maturity);
    }

    /// @dev LockManager's checks on the same bounds: amounts match the signed rate (within one
    ///      minor unit), deposit, fee and markup in bounds, a markup only to an active
    ///      partner, and the rate near the oracle.
    function _checkEconomics(WindowQuote calldata q, uint256 usdcNotional) internal view {
        (uint256 baseAmt, uint256 quoteAmt) = q.side == Side.SELL_BASE
            ? (q.deliverAmount, q.receiveAmount)
            : (q.receiveAmount, q.deliverAmount);
        uint256 expectedQuote = (baseAmt * q.rate) / WAD;
        uint256 diff =
            expectedQuote > quoteAmt ? expectedQuote - quoteAmt : quoteAmt - expectedQuote;
        if (diff > 1) revert AmountsDoNotMatchRate(expectedQuote, quoteAmt);

        Bounds memory p = _bounds();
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

    /// @dev LockManager's economic bounds, read in one call.
    struct Bounds {
        uint16 minDepositBps;
        uint16 maxDepositBps;
        uint16 maxFeeBps;
        uint16 maxQuoteDeviationBps;
        uint16 maxMarkupBps;
    }

    function _bounds() internal view returns (Bounds memory b) {
        (
            ,,
            b.minDepositBps,
            b.maxDepositBps,,
            b.maxFeeBps,
            b.maxQuoteDeviationBps,
            b.maxMarkupBps
        ) = lockManager.params();
    }

    /// @dev The PRICER key is LockManager's: one key signs both kinds of quote, each under its
    ///      own EIP-712 domain, so a signature for one contract never works on the other.
    function _requirePricer(bytes32 digest, bytes calldata signature) internal view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, signature);
        if (
            err != ECDSA.RecoverError.NoError
                || !IAccessControl(address(lockManager)).hasRole(Roles.PRICER, signer)
        ) {
            revert InvalidSignature();
        }
    }

    /// @dev The reserve follows the remainder: ceil(reserve at creation × remaining / notional
    ///      at creation), so it stays above zero while anything is open and never grows.
    ///      CertaPool has no partial release, so the reserve is released and taken again at
    ///      the smaller size. If the pool is over-reserved (hedge losses written off below its
    ///      reserves) taking it again would revert; the larger reserve is kept instead, so a
    ///      drawdown is never blocked by the pool's state.
    function _shrinkReserve(uint256 lockId, Lock storage l, Window storage w) internal {
        uint256 target = Math.mulDiv(w.reserve, l.usdcNotional, w.usdcNotional, Math.Rounding.Ceil);
        uint256 current = l.reserve;
        if (target >= current) return;
        if (pool.reservedAssets() - current + target > pool.totalAssets()) return;
        pool.releaseReserve(lockId);
        pool.reserve(lockId, target);
        l.reserve = target;
    }

    function _close(uint256 lockId, Lock storage l, LockStatus status) internal {
        l.status = status;
        pool.releaseReserve(lockId);
        risk.releaseLock(l.customer, l.pairId, l.side, l.usdcNotional);
        emit LockClosed(lockId, status);
    }
}
