// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Test only. A withdrawal target that spends all the gas it is given.
contract GasBurner {
    receive() external payable {
        while (gasleft() > 1000) {}
    }
}
