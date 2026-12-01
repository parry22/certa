// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

/// @title Hello
/// @notice Phase 0 smoke-test contract: proves the toolchain compiles, tests, deploys
///         and verifies on Arc. Replaced by the real contracts in Phase 1.
contract Hello {
    address public immutable owner;
    string public greeting;

    event GreetingChanged(address indexed by, string greeting);

    error NotOwner();
    error EmptyGreeting();

    constructor(string memory initialGreeting) {
        if (bytes(initialGreeting).length == 0) revert EmptyGreeting();
        owner = msg.sender;
        greeting = initialGreeting;
        emit GreetingChanged(msg.sender, initialGreeting);
    }

    function setGreeting(string calldata newGreeting) external {
        if (msg.sender != owner) revert NotOwner();
        if (bytes(newGreeting).length == 0) revert EmptyGreeting();
        greeting = newGreeting;
        emit GreetingChanged(msg.sender, newGreeting);
    }
}
