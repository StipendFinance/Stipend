// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {StipendVault} from "../src/StipendVault.sol";
import {RateOracle} from "../src/RateOracle.sol";

contract Deploy is Script {
    address constant KHYPE = 0x248888D396A546A69A188f3Deb476964e581E9d0;

    function run() external {
        address keeper = vm.envAddress("KEEPER");
        uint256 rate = vm.envUint("START_RATE");
        vm.startBroadcast();
        RateOracle o = new RateOracle(keeper, rate);
        StipendVault v = new StipendVault(KHYPE, address(o), keeper);
        vm.stopBroadcast();
        console.log("oracle", address(o));
        console.log("vault", address(v));
    }
}
