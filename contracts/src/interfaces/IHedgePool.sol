// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @notice The pool hooks HedgeVault uses to move hedge margin (v1.2).
interface IHedgePool {
    function asset() external view returns (address);
    function totalAssets() external view returns (uint256);
    function hedgeOutstanding() external view returns (uint256);
    function liquidFreeAssets() external view returns (uint256);
    function sendToHedge(address to, uint256 amount) external;
    function hedgeReturned(uint256 amount) external returns (uint256 principal);
    function writeOffHedge(uint256 amount) external;
}
