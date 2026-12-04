// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {ILockManager} from "./ILockManager.sol";
import {Drawdown, Window} from "../libraries/WindowTypes.sol";

interface IWindowLockManager is ILockManager {
    function getWindow(uint256 lockId) external view returns (Window memory);
    function recordDrawdown(uint256 lockId, uint256 usdcAmount) external returns (Drawdown memory);
}
