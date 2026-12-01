// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Lock, LockStatus} from "../libraries/Types.sol";

interface ILockManager {
    function getLock(uint256 lockId) external view returns (Lock memory);
    function close(uint256 lockId, LockStatus status) external;
}
