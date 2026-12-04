// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IAggregatorV3} from "../interfaces/IAggregatorV3.sol";
import {IPyth, PythPrice} from "../interfaces/IPyth.sol";

/// @title PythPriceFeed
/// @notice One Pyth price (spot or EMA) exposed through the Chainlink AggregatorV3 interface,
///         so OracleAdapter can use it as a source unchanged. Built for Certa Stock Locks,
///         where the sources are Pyth equity feeds (e.g. AAPL/USD) on Base Sepolia.
/// @dev Answers have 8 decimals whatever Pyth's exponent. `updatedAt` is Pyth's publish time,
///      so OracleAdapter's `maxStaleness` is the staleness check. This feed adds two checks
///      of its own: a non-positive price and a confidence interval wider than `maxConfBps`
///      of the price both revert, so OracleAdapter never prices off them.
///      Pyth's publish time can run a second or two ahead of an L2 block's timestamp; such a
///      price is reported as published now rather than refused.
contract PythPriceFeed is IAggregatorV3 {
    uint256 internal constant BPS = 10_000;
    uint8 internal constant DECIMALS = 8;

    IPyth public immutable pyth;
    bytes32 public immutable priceId;
    /// @notice Read Pyth's exponentially weighted moving average instead of the spot price.
    bool public immutable useEma;
    /// @notice Widest confidence interval accepted, as a share of the price.
    uint16 public immutable maxConfBps;
    string public description;

    error InvalidConfig();
    error NonPositivePrice(int64 price);
    error ConfidenceTooWide(uint64 conf, int64 price);
    error ExponentOutOfRange(int32 expo);

    constructor(
        IPyth pyth_,
        bytes32 priceId_,
        bool useEma_,
        uint16 maxConfBps_,
        string memory description_
    ) {
        if (address(pyth_) == address(0) || priceId_ == bytes32(0)) {
            revert InvalidConfig();
        }
        if (maxConfBps_ == 0 || maxConfBps_ > 1000) revert InvalidConfig();
        pyth = pyth_;
        priceId = priceId_;
        useEma = useEma_;
        maxConfBps = maxConfBps_;
        description = description_;
    }

    function decimals() external pure override returns (uint8) {
        return DECIMALS;
    }

    function latestRoundData()
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        PythPrice memory p = useEma ? pyth.getEmaPriceUnsafe(priceId) : pyth.getPriceUnsafe(priceId);
        if (p.price <= 0) revert NonPositivePrice(p.price);
        // casting is safe: p.price > 0 was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 price = uint256(int256(p.price));
        if (uint256(p.conf) * BPS > price * maxConfBps) revert ConfidenceTooWide(p.conf, p.price);

        uint256 answer = _toDecimals(price, p.expo);
        if (answer == 0) revert NonPositivePrice(p.price);
        uint256 updatedAt = p.publishTime > block.timestamp ? block.timestamp : p.publishTime;
        // casting is safe: publish times fit in uint80, and answer < 2^63 * 10^18 < 2^255.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (uint80(updatedAt), int256(answer), updatedAt, updatedAt, uint80(updatedAt));
    }

    /// @dev price × 10^expo, expressed with DECIMALS decimals.
    function _toDecimals(uint256 price, int32 expo) internal pure returns (uint256) {
        if (expo < -18 || expo > 10) revert ExponentOutOfRange(expo);
        int256 shift = int256(uint256(DECIMALS)) + expo;
        // casting is safe: -10 <= shift <= 18 from the range check above.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (shift >= 0) return price * 10 ** uint256(shift);
        // forge-lint: disable-next-line(unsafe-typecast)
        return price / 10 ** uint256(-shift);
    }
}
