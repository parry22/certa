/** ABIs for the Stock Locks contracts (contracts/src/stocks). */
import { parseAbi } from "viem";

const STRUCTS = [
  "struct StockQuote { address customer; bytes32 stockId; uint8 product; uint8 direction; uint256 quantity; uint256 lowerStrike; uint256 upperStrike; uint256 deposit; uint256 fee; uint256 partnerMarkup; bytes32 partnerId; uint64 eventTime; uint64 maturity; uint64 expiry; uint256 nonce; }",
  "struct StockLock { address creator; bytes32 stockId; uint8 product; uint8 direction; uint8 status; uint64 createdAt; uint64 eventTime; uint64 maturity; uint64 grace; uint256 quantity; uint256 lowerStrike; uint256 upperStrike; uint256 multiplierAtLock; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "struct StockSettlement { uint256 nav; uint256 multiplier; uint64 navUpdatedAt; int256 pnl; }",
] as const;

export const stockLockManagerAbi = parseAbi([
  ...STRUCTS,
  "function createLock(StockQuote q, bytes signature) returns (uint256)",
  "function settle(uint256 lockId, uint80 roundId)",
  "function settleDefault(uint256 lockId, uint80 roundId)",
  "function getLock(uint256 lockId) view returns (StockLock)",
  "function getSettlement(uint256 lockId) view returns (StockSettlement)",
  "function payoff(uint256 lockId, uint256 nav) view returns (int256)",
  "function defaultableAt(uint256 lockId) view returns (uint256)",
  "function floatAvailable() view returns (uint256)",
  "function nextLockId() view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function transferFrom(address from, address to, uint256 tokenId)",
  "function kybApproved(address account) view returns (bool)",
  "function setKyb(address[] accounts, bool approved)",
  "function stockEnabled(bytes32 stockId) view returns (bool)",
  "function quoteNonceUsed(uint256 nonce) view returns (bool)",
  "function claimable(address token, address account) view returns (uint256)",
  "function claim(address token)",
  "function advanceMaturity(uint256 lockId, uint64 newMaturity)",
  "event LockCreated(uint256 indexed lockId, address indexed creator, bytes32 indexed stockId, StockLock lock, uint256 fee, uint256 partnerMarkup, uint256 nonce)",
  "event LockSettled(uint256 indexed lockId, address indexed holder, uint256 nav, uint256 multiplier, int256 pnl, uint256 navUpdatedAt)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "error NotCustomer()",
  "error NotKybApproved(address account)",
  "error QuoteExpired(uint64 expiry)",
  "error NonceUsed(uint256 nonce)",
  "error InvalidSignature()",
  "error StockDisabled(bytes32 stockId)",
  "error InvalidTenor(uint256 tenor)",
  "error InvalidAmounts()",
  "error InvalidStrikes()",
  "error InvalidEventTime(uint64 eventTime)",
  "error StrikeOffOracle(uint256 strike, uint256 nav)",
  "error DepositOutOfBounds(uint256 deposit, uint256 min, uint256 max)",
  "error FeeTooHigh(uint256 fee, uint256 max)",
  "error MarkupTooHigh(uint256 markup, uint256 max)",
  "error MarkupWithoutPartner()",
  "error ReserveTooSmall(uint256 usdcNotional)",
  "error LockNotActive(uint256 lockId)",
  "error NotMatured(uint64 maturity)",
  "error NotHolderOrKeeper()",
  "error GraceNotElapsed(uint256 defaultableAt)",
  "error DepositCoversLoss()",
  "error SandboxOnly(uint256 chainId)",
  "error NotEarlier(uint64 maturity, uint64 requested)",
  "error UnknownStock(bytes32 stockId)",
  "error OraclePaused(bytes32 stockId)",
  "error StalePrice(uint256 updatedAt, uint256 maxStaleness)",
  "error InvalidPrice()",
  "error NotFirstRoundAtMaturity(uint80 roundId)",
  "error LimitExceeded(bytes32 limit, uint256 attempted, uint256 max)",
  "error NewLocksPaused()",
  "error PairIsPaused(bytes32 pairId)",
  "error ReserveExceedsAssets(uint256 requested, uint256 available)",
  "error ClaimNotYetFunded(address token, uint256 owed, uint256 balance)",
  "error NothingToClaim()",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC721InvalidOwner(address owner)",
  "error ERC721NonexistentToken(uint256 tokenId)",
  "error ERC721InsufficientApproval(address operator, uint256 tokenId)",
  "error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)",
]);

export const navOracleAbi = parseAbi([
  "function latestNav(bytes32 stockId) view returns (uint256 nav, uint256 updatedAt, uint256 multiplier)",
  "function stocks(bytes32 stockId) view returns (address token, address feed, uint64 maxStaleness)",
  "function registry() view returns (address)",
]);

/** Chainlink AggregatorV3 plus the stand-in's `mirror`. */
export const navFeedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 roundId) view returns (uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80)",
  "function latestRound() view returns (uint80)",
  "function mirror(int256 answer, uint64 updatedAt)",
  "error UpdatedAtOutOfOrder(uint256 updatedAt, uint256 latest)",
  "error UpdatedAtInFuture(uint256 updatedAt)",
  "error NoDataPresent()",
]);

export const b20TokenAbi = parseAbi([
  "function multiplier() view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function setMultiplier(uint256 multiplier)",
]);

export const b20RegistryAbi = parseAbi([
  "function getOracleParams(address token) view returns (uint256 multiplier, bool paused)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet()",
  "function lastFaucetAt(address) view returns (uint64)",
  "function faucetCooldown() view returns (uint64)",
  "error FaucetCoolingDown(uint64 nextAt)",
]);

export const PRODUCT = { forward: 0, earnings: 1, collar: 2 } as const;
export const DIRECTION = { long: 0, short: 1 } as const;
export const LOCK_STATUS = ["None", "Active", "Settled", "Defaulted"] as const;
export type Product = keyof typeof PRODUCT;
export type Direction = keyof typeof DIRECTION;
export const PRODUCT_NAMES: Record<Product, string> = {
  forward: "Forward",
  earnings: "Earnings lock",
  collar: "Zero-cost collar",
};
export const productOf = (n: number): Product =>
  (["forward", "earnings", "collar"] as const)[n] ?? "forward";
export const directionOf = (n: number): Direction => (n === 1 ? "short" : "long");
