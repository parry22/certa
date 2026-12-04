/**
 * Hand-written ABI fragments for the Stock Locks contracts this app reads and writes. They
 * follow contracts/src (LockManager, SandboxLockManager, Settlement, OracleAdapter,
 * PythPriceFeed, RiskManager, TestToken) and OpenZeppelin's ERC-20 errors, so viem can
 * decode every custom error into a name and arguments.
 */
import { parseAbi } from "viem";

const LOCK_STRUCTS = [
  "struct Quote { address customer; address receiver; bytes32 pairId; uint8 side; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 fee; uint256 partnerMarkup; uint256 deposit; uint64 maturity; uint64 expiry; uint256 nonce; bytes32 partnerId; }",
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
] as const;

/** Errors any lock transaction can surface, from every contract it passes through. */
const ERRORS = [
  // LockManager
  "error NotCustomer()",
  "error NotKybApproved(address account)",
  "error QuoteExpired(uint64 expiry)",
  "error NonceUsed(uint256 nonce)",
  "error InvalidSignature()",
  "error PairDisabled(bytes32 pairId)",
  "error InvalidTenor(uint256 tenor)",
  "error InvalidAmounts()",
  "error AmountsDoNotMatchRate(uint256 expected, uint256 quoted)",
  "error DepositOutOfBounds(uint256 deposit, uint256 min, uint256 max)",
  "error FeeTooHigh(uint256 fee, uint256 max)",
  "error RateOffOracle(uint256 rate, uint256 oracleMid)",
  "error LockNotActive(uint256 lockId)",
  "error ReserveTooSmall(uint256 usdcNotional)",
  // SandboxLockManager
  "error NotEarlier(uint64 maturity, uint64 requested)",
  // Settlement
  "error NotMatured(uint64 maturity)",
  "error NotCustomerOrKeeper()",
  // OracleAdapter and PythPriceFeed
  "error PairNotConfigured(bytes32 pairId)",
  "error StalePrice(address feed, uint256 updatedAt)",
  "error InvalidPrice(address feed)",
  "error PricesDisagree(uint256 primary, uint256 secondary)",
  "error NonPositivePrice(int64 price)",
  "error ConfidenceTooWide(uint64 conf, int64 price)",
  "error PriceFeedNotFound()",
  // RiskManager
  "error NewLocksPaused()",
  "error PairIsPaused(bytes32 pairId)",
  "error LimitExceeded(bytes32 limit, uint256 attempted, uint256 max)",
  // TestToken and OpenZeppelin ERC-20
  "error FaucetCoolingDown(uint64 nextAt)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)",
] as const;

export const lockManagerAbi = parseAbi([
  ...LOCK_STRUCTS,
  ...ERRORS,
  "function createLock(Quote q, bytes signature) returns (uint256 lockId)",
  "function getLock(uint256 lockId) view returns (Lock)",
  "function nextLockId() view returns (uint256)",
  "function kybApproved(address account) view returns (bool)",
  "function setKyb(address[] accounts, bool approved)",
  "function advanceMaturity(uint256 lockId, uint64 newMaturity)",
  "function params() view returns (uint64 minTenor, uint64 maxTenor, uint16 minDepositBps, uint16 maxDepositBps, uint16 reserveBps, uint16 maxFeeBps, uint16 maxQuoteDeviationBps, uint16 maxMarkupBps)",
  "event LockCreated(uint256 indexed lockId, address indexed customer, bytes32 indexed pairId, Lock lock, uint256 fee, uint256 partnerMarkup, uint256 quoteNonce)",
]);

export const settlementAbi = parseAbi([
  ...LOCK_STRUCTS,
  ...ERRORS,
  "function settle(uint256 lockId)",
  "function floatAvailable(address token) view returns (uint256)",
]);

export const oracleAbi = parseAbi([
  ...ERRORS,
  "function price(bytes32 pairId) view returns (uint256)",
]);

export const pythAbi = parseAbi([
  ...ERRORS,
  "struct Price { int64 price; uint64 conf; int32 expo; uint256 publishTime; }",
  "function getPriceUnsafe(bytes32 id) view returns (Price)",
  "function getEmaPriceUnsafe(bytes32 id) view returns (Price)",
  "function getUpdateFee(bytes[] updateData) view returns (uint256)",
  "function updatePriceFeeds(bytes[] updateData) payable",
  // MockPyth on the local chain only.
  "function setBoth(bytes32 id, int64 price, uint64 conf, int32 expo)",
]);

export const tokenAbi = parseAbi([
  ...ERRORS,
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet()",
  "function faucetAmount() view returns (uint256)",
  "function lastFaucetAt(address) view returns (uint64)",
  "function faucetCooldown() view returns (uint64)",
]);

/** Side as LockManager encodes it: SELL_BASE delivers USDC (buy the stock later). */
export const SIDE = { buy: 0, sell: 1 } as const;
export const LOCK_STATUS = ["None", "Active", "Settled", "Cancelled", "Defaulted"] as const;
