// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface ICertaPool {
    function reserve(uint256 lockId, uint256 amount) external;
    function releaseReserve(uint256 lockId) external;
    function reservedAssets() external view returns (uint256);
    function totalAssets() external view returns (uint256);
}
