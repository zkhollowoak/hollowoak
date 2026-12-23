// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Worthless stand-in for USDG on local chains and testnet. Anyone can mint.
contract TestUSDG is ERC20("Test USDG", "tUSDG") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        require(amount <= 10_000e6, "max 10,000 per mint");
        _mint(to, amount);
    }
}
