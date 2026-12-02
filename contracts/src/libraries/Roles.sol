// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice Role identifiers shared by every Certa contract.
/// @dev ADMIN is OpenZeppelin's DEFAULT_ADMIN_ROLE (0x00): a Safe multisig on mainnet.
library Roles {
    /// @notice Signs quotes off-chain (EIP-712). Never sends transactions.
    bytes32 internal constant PRICER = keccak256("certa.role.PRICER");
    /// @notice Settles locks at maturity and declares defaults.
    bytes32 internal constant KEEPER = keccak256("certa.role.KEEPER");
    /// @notice Pauses new locks (globally or per pair). Only ADMIN sets risk limits and unpauses.
    bytes32 internal constant RISK = keccak256("certa.role.RISK");
    /// @notice Can only pause new locks (fast incident response).
    bytes32 internal constant PAUSER = keccak256("certa.role.PAUSER");
    /// @notice Maintains the KYB allowlist.
    bytes32 internal constant COMPLIANCE = keccak256("certa.role.COMPLIANCE");
    /// @notice Withdraws surplus settlement float.
    bytes32 internal constant TREASURY = keccak256("certa.role.TREASURY");
    /// @notice Pushes prices into a PushedPriceFeed.
    bytes32 internal constant FEEDER = keccak256("certa.role.FEEDER");
    /// @notice Moves pool USDC to allowlisted venues as hedge margin, within HedgeVault's caps.
    bytes32 internal constant HEDGER = keccak256("certa.role.HEDGER");
    /// @notice Contracts allowed to move escrow, pool reserves and exposure (LockManager, Settlement).
    bytes32 internal constant OPERATOR = keccak256("certa.role.OPERATOR");
}
