// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Hello} from "../src/Hello.sol";

contract HelloTest is Test {
    Hello internal hello;
    address internal stranger = makeAddr("stranger");

    event GreetingChanged(address indexed by, string greeting);

    function setUp() public {
        hello = new Hello("Know the number.");
    }

    function test_constructor_setsOwnerAndGreeting() public view {
        assertEq(hello.owner(), address(this));
        assertEq(hello.greeting(), "Know the number.");
    }

    function test_constructor_revertsOnEmptyGreeting() public {
        vm.expectRevert(Hello.EmptyGreeting.selector);
        new Hello("");
    }

    function test_setGreeting_updatesAndEmits() public {
        vm.expectEmit(true, false, false, true, address(hello));
        emit GreetingChanged(address(this), "Every payment, guaranteed.");
        hello.setGreeting("Every payment, guaranteed.");
        assertEq(hello.greeting(), "Every payment, guaranteed.");
    }

    function test_setGreeting_revertsForNonOwner() public {
        vm.prank(stranger);
        vm.expectRevert(Hello.NotOwner.selector);
        hello.setGreeting("hijack");
    }

    function test_setGreeting_revertsOnEmpty() public {
        vm.expectRevert(Hello.EmptyGreeting.selector);
        hello.setGreeting("");
    }

    function testFuzz_setGreeting_onlyOwner(address caller, string calldata g) public {
        vm.assume(bytes(g).length > 0);
        vm.prank(caller);
        if (caller != address(this)) vm.expectRevert(Hello.NotOwner.selector);
        hello.setGreeting(g);
    }
}
