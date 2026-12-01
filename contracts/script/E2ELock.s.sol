// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../src/CertaPool.sol";
import {LockManager} from "../src/LockManager.sol";
import {Settlement} from "../src/Settlement.sol";
import {PushedPriceFeed} from "../src/oracles/PushedPriceFeed.sol";
import {Lock, LockStatus, Quote, Side} from "../src/libraries/Types.sol";

/// @notice End-to-end lock on a live chain, in two steps (the second after maturity):
///   1. `create()`: seed the pool, fund the float, sign a quote as PRICER, create the lock.
///   2. `settle()`: deliver USDC, receive exactly the locked EURC, get the deposit back.
/// The deployer plays every role (PRICER, customer, treasury) on testnet.
/// Env: DEPLOYER_PRIVATE_KEY, E2E_NOTIONAL (USDC minor units, default 5e6).
contract E2ELock is Script {
    bytes32 internal constant PAIR = keccak256("USDC/EURC");
    uint256 internal constant WAD = 1e18;

    function _addr(string memory name) internal view returns (address) {
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        return vm.parseJsonAddress(vm.readFile(path), string.concat(".", name));
    }

    function _key() internal view returns (uint256) {
        return block.chainid == 31337
            ? vm.envOr(
                "DEPLOYER_PRIVATE_KEY",
                uint256(0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80)
            )
            : vm.envUint("DEPLOYER_PRIVATE_KEY");
    }

    function create() external returns (uint256 lockId) {
        uint256 key = _key();
        LockManager lm = LockManager(_addr("LockManager"));
        Quote memory q = _buildQuote(lm, vm.addr(key));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, lm.hashQuote(q));

        vm.startBroadcast(key);
        _prepare(lm, q);
        lm.usdc().approve(address(lm), q.deposit + q.fee + q.partnerMarkup);
        lockId = lm.createLock(q, abi.encodePacked(r, s, v));
        vm.stopBroadcast();

        console.log("lockId", lockId);
        console.log("maturity", q.maturity);
        console.log("receive EURC (minor units)", q.receiveAmount);
    }

    function _buildQuote(LockManager lm, address me) internal view returns (Quote memory q) {
        uint256 notional = vm.envOr("E2E_NOTIONAL", uint256(5e6));
        uint256 rate = 0.918e18;
        (uint64 minTenor,,,,,,,) = lm.params();
        q = Quote({
            customer: me,
            receiver: me,
            pairId: PAIR,
            side: Side.SELL_BASE,
            deliverAmount: notional,
            receiveAmount: (notional * rate) / WAD,
            rate: rate,
            fee: (notional * 30) / 10_000,
            partnerMarkup: 0,
            deposit: (notional * 500) / 10_000,
            maturity: uint64(block.timestamp) + minTenor + 2 minutes,
            expiry: uint64(block.timestamp) + 10 minutes,
            nonce: block.timestamp,
            partnerId: bytes32(0)
        });
    }

    /// @dev KYB-allowlist the customer, refresh feeds, seed pool capital and the EURC float.
    function _prepare(LockManager lm, Quote memory q) internal {
        address[] memory kyb = new address[](1);
        kyb[0] = q.customer;
        if (!lm.kybApproved(q.customer)) lm.setKyb(kyb, true);
        PushedPriceFeed(_addr("PriceFeedPrimary")).push(91_800_000);
        PushedPriceFeed(_addr("PriceFeedSecondary")).push(91_800_000);

        CertaPool pool = CertaPool(_addr("CertaPool"));
        IERC20 usdc = lm.usdc();
        uint256 seed = q.deliverAmount / 2; // reserve is 10% of notional; keeps utilisation at 20%
        if (pool.totalAssets() < seed) {
            usdc.approve(address(pool), seed);
            pool.deposit(seed, q.customer);
        }

        Settlement settlement = Settlement(_addr("Settlement"));
        (, address eurcAddr,) = lm.pairs(PAIR);
        if (settlement.floatAvailable(eurcAddr) < q.receiveAmount) {
            IERC20(eurcAddr).approve(address(settlement), q.receiveAmount);
            settlement.fundFloat(IERC20(eurcAddr), q.receiveAmount);
        }
    }

    function settle(uint256 lockId) external {
        uint256 key = _key();
        LockManager lm = LockManager(_addr("LockManager"));
        Settlement settlement = Settlement(_addr("Settlement"));
        Lock memory l = lm.getLock(lockId);
        require(l.status == LockStatus.Active, "E2E: lock not active");
        require(block.timestamp >= l.maturity, "E2E: not matured yet");
        IERC20 receiveToken = IERC20(l.receiveToken);
        uint256 before = receiveToken.balanceOf(l.receiver);

        vm.startBroadcast(key);
        IERC20(l.deliverToken).approve(address(settlement), l.deliverAmount);
        settlement.settle(lockId);
        vm.stopBroadcast();

        uint256 got = receiveToken.balanceOf(l.receiver) - before;
        console.log("received (minor units)", got);
        require(got == l.receiveAmount, "E2E: payout differs from locked amount");
        require(lm.getLock(lockId).status == LockStatus.Settled, "E2E: not settled");
    }
}
