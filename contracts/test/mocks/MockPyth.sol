// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IPyth, PythPrice} from "../../src/interfaces/IPyth.sol";

/// @notice Stand-in for Pyth's on-chain contract: prices are set directly, not from signed
///         Hermes updates. Tests and the local chain only.
contract MockPyth is IPyth {
    mapping(bytes32 id => PythPrice) internal _spot;
    mapping(bytes32 id => PythPrice) internal _ema;

    error PriceFeedNotFound();

    function setPrice(bytes32 id, int64 price, uint64 conf, int32 expo, uint256 publishTime)
        public
    {
        _spot[id] = PythPrice(price, conf, expo, publishTime);
    }

    function setEmaPrice(bytes32 id, int64 price, uint64 conf, int32 expo, uint256 publishTime)
        public
    {
        _ema[id] = PythPrice(price, conf, expo, publishTime);
    }

    /// @notice Spot and EMA at the same price, published now.
    function setBoth(bytes32 id, int64 price, uint64 conf, int32 expo) external {
        setPrice(id, price, conf, expo, block.timestamp);
        setEmaPrice(id, price, conf, expo, block.timestamp);
    }

    function getPriceUnsafe(bytes32 id) external view returns (PythPrice memory p) {
        p = _spot[id];
        if (p.publishTime == 0) revert PriceFeedNotFound();
    }

    function getEmaPriceUnsafe(bytes32 id) external view returns (PythPrice memory p) {
        p = _ema[id];
        if (p.publishTime == 0) revert PriceFeedNotFound();
    }

    function getUpdateFee(bytes[] calldata updateData) external pure returns (uint256) {
        return updateData.length;
    }

    function updatePriceFeeds(bytes[] calldata) external payable {}
}
