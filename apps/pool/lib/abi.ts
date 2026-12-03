/**
 * Hand-written ABI fragments for the contracts this app reads and writes. They follow
 * contracts/src (CertaPool, RiskManager, LockManager, FeeRouter) and OpenZeppelin's ERC-20 /
 * ERC-4626 errors, so viem can decode every custom error into a name and arguments.
 */
import { parseAbi } from "viem";

export const poolAbi = parseAbi([
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function reservedAssets() view returns (uint256)",
  "function freeAssets() view returns (uint256)",
  "function liquidFreeAssets() view returns (uint256)",
  "function utilisationBps() view returns (uint256)",
  "function claimableUnderCap() view returns (uint256)",
  "function withdrawalNotice() view returns (uint64)",
  "function queuedShares() view returns (uint256)",
  "function hedgeOutstanding() view returns (uint256)",
  "function riskManager() view returns (address)",
  "function nextRequestId() view returns (uint256)",
  "function requests(uint256) view returns (address owner, address receiver, uint256 shares, uint256 assetsAtRequest, uint64 claimableAt, bool open)",
  "function previewDeposit(uint256 assets) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function maxDeposit(address) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function requestRedeem(uint256 shares, address receiver) returns (uint256 requestId)",
  "function claim(uint256 requestId, uint256 shares) returns (uint256 assets)",
  "function cancelWithdrawal(uint256 requestId)",
  "event WithdrawalRequested(uint256 indexed requestId, address indexed owner, address receiver, uint256 shares, uint64 claimableAt)",
  // CertaPool
  "error ReserveExceedsAssets(uint256 requested, uint256 available)",
  "error UseRequestRedeem()",
  "error ZeroShares()",
  "error ZeroReceiver()",
  "error NotRequestOwner()",
  "error RequestNotOpen()",
  "error NoticeNotElapsed(uint64 claimableAt)",
  "error InsufficientFreeAssets(uint256 needed, uint256 free)",
  "error ClaimExceedsRequest(uint256 shares, uint256 requested)",
  "error UtilisationCapReached(uint256 assets, uint256 claimable)",
  // OpenZeppelin ERC-20 / ERC-4626 / SafeERC20
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC20InvalidReceiver(address receiver)",
  "error ERC20InvalidSender(address sender)",
  "error ERC4626ExceededMaxDeposit(address receiver, uint256 assets, uint256 max)",
  "error SafeERC20FailedOperation(address token)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InvalidSpender(address spender)",
]);

export const riskManagerAbi = parseAbi([
  "function limits() view returns (uint256 maxPerLock, uint256 maxPerCustomer, uint256 maxNetPerPair, uint16 maxUtilisationBps)",
  "function paused() view returns (bool)",
]);

export const lockManagerAbi = parseAbi([
  "function params() view returns (uint64 minTenor, uint64 maxTenor, uint16 minDepositBps, uint16 maxDepositBps, uint16 reserveBps, uint16 maxFeeBps, uint16 maxQuoteDeviationBps, uint16 maxMarkupBps)",
]);

export const feeRouterAbi = parseAbi([
  "function poolShareBps() view returns (uint16)",
  "event FeeDistributed(uint256 indexed lockId, bytes32 indexed partnerId, uint256 fee, uint256 toPool, uint256 toProtocol, uint256 toPartner)",
]);
