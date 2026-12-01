// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Side} from "../libraries/Types.sol";

interface IRiskManager {
    function registerLock(
        address customer,
        bytes32 pairId,
        Side side,
        uint256 usdcNotional,
        uint256 reserve
    ) external;
    /// @notice Maximum pool utilisation (reserved / total assets), in basis points.
    function maxUtilisationBps() external view returns (uint16);
    function releaseLock(address customer, bytes32 pairId, Side side, uint256 usdcNotional) external;
}
