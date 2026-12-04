// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice Stand-ins exist only because Base Sepolia has no B20 tokens, registry or NAV
///         feeds. They refuse every chain but Base Sepolia and the local chain, so none can
///         ever pass for the real thing on a mainnet.
abstract contract TestnetOnly {
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant LOCAL = 31_337;

    error TestnetOnlyChain(uint256 chainId);

    constructor() {
        if (block.chainid != BASE_SEPOLIA && block.chainid != LOCAL) {
            revert TestnetOnlyChain(block.chainid);
        }
    }
}
