// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

interface IFeeRouter {
    function distribute(uint256 lockId, uint256 fee, bytes32 partnerId) external;
}
