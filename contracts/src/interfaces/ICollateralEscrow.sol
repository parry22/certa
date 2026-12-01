// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface ICollateralEscrow {
    function recordDeposit(uint256 lockId, uint256 amount) external;
    function release(uint256 lockId, address to, uint256 amount) external;
    function depositOf(uint256 lockId) external view returns (uint256);
}
