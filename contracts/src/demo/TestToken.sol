// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestToken
/// @notice A worthless 6-decimal testnet token for the Certa Stock Locks demo: test USDC, and
///         stand-ins for tokenized stocks (no tokenized-stock token exists on Base Sepolia).
///         A stock stand-in carries no shareholder rights and no claim on any real share.
/// @dev Anyone may take `faucetAmount` once per `faucetCooldown`; MINTER mints freely (the
///      deployer, to seed the pool and the settlement float). Refuses to deploy outside
///      testnets and the local chain, so it can never pass for a real asset on a mainnet.
contract TestToken is ERC20, AccessControl {
    bytes32 public constant MINTER = keccak256("certa.role.MINTER");

    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant ARC_TESTNET = 5_042_002;
    uint256 internal constant ARBITRUM_SEPOLIA = 421_614;
    uint256 internal constant LOCAL = 31_337;

    uint256 public immutable faucetAmount;
    uint64 public immutable faucetCooldown;
    mapping(address account => uint64) public lastFaucetAt;

    event FaucetUsed(address indexed account, uint256 amount);

    error TestnetOnly(uint256 chainId);
    error FaucetCoolingDown(uint64 nextAt);

    constructor(
        address admin,
        string memory name_,
        string memory symbol_,
        uint256 faucetAmount_,
        uint64 faucetCooldown_
    ) ERC20(name_, symbol_) {
        if (
            block.chainid != BASE_SEPOLIA && block.chainid != ARC_TESTNET
                && block.chainid != ARBITRUM_SEPOLIA && block.chainid != LOCAL
        ) revert TestnetOnly(block.chainid);
        faucetAmount = faucetAmount_;
        faucetCooldown = faucetCooldown_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER, admin);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external onlyRole(MINTER) {
        _mint(to, amount);
    }

    /// @notice Take `faucetAmount` of this test token.
    function faucet() external {
        uint64 last = lastFaucetAt[msg.sender];
        if (last != 0 && block.timestamp < last + faucetCooldown) {
            revert FaucetCoolingDown(last + faucetCooldown);
        }
        // casting is safe: block timestamps fit in uint64.
        // forge-lint: disable-next-line(unsafe-typecast)
        lastFaucetAt[msg.sender] = uint64(block.timestamp);
        _mint(msg.sender, faucetAmount);
        emit FaucetUsed(msg.sender, faucetAmount);
    }
}
