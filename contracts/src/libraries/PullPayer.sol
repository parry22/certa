// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Pays out tokens, and if a transfer fails (USDC and EURC can block addresses),
///         keeps the amount claimable instead of reverting. Settlement must never be
///         blocked by one recipient.
abstract contract PullPayer {
    using SafeERC20 for IERC20;

    mapping(address token => mapping(address account => uint256)) public claimable;
    mapping(address token => uint256) public totalClaimable;

    event PaymentDeferred(address indexed token, address indexed to, uint256 amount);
    event Claimed(address indexed token, address indexed account, uint256 amount);

    error NothingToClaim();
    /// @notice The contract does not hold enough of `token` yet (for example, a settlement
    ///         payout owed while the float is being refilled). Try again later.
    error ClaimNotYetFunded(address token, uint256 owed, uint256 balance);

    function _pay(IERC20 token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!token.trySafeTransfer(to, amount)) _defer(token, to, amount);
    }

    /// @dev Record `amount` as owed to `to`, claimable later by `to` only.
    function _defer(IERC20 token, address to, uint256 amount) internal {
        claimable[address(token)][to] += amount;
        totalClaimable[address(token)] += amount;
        emit PaymentDeferred(address(token), to, amount);
    }

    /// @notice Claim a deferred payment. Only to the original recipient, so a blocked
    ///         address cannot redirect funds elsewhere.
    function claim(address token) external {
        uint256 amount = claimable[token][msg.sender];
        if (amount == 0) revert NothingToClaim();
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance < amount) revert ClaimNotYetFunded(token, amount, balance);
        claimable[token][msg.sender] = 0;
        totalClaimable[token] -= amount;
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Claimed(token, msg.sender, amount);
    }
}
