// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {FloorTreasury} from "../src/FloorTreasury.sol";
import {SponsorCreditPool} from "../src/SponsorCreditPool.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";

contract DeployUpgrades is Script {
    address constant DEFAULT_BORROWER = 0x2335429aff3a41a18667E6F3539497cA458f7a5B;

    function run() external {
        string memory rawKey = vm.envString("PRIVATE_KEY");
        uint256 pk = bytes(rawKey).length >= 2 && bytes(rawKey)[0] == "0" && bytes(rawKey)[1] == "x"
            ? vm.parseUint(rawKey)
            : vm.parseUint(string.concat("0x", rawKey));

        address borrower = vm.envOr("DEMO_BORROWER", DEFAULT_BORROWER);
        uint256 seedFloor = vm.envOr("SEED_FLOOR_WEI", uint256(0.05 ether));
        uint256 seedLine = vm.envOr("SEED_LINE_WEI", uint256(0.02 ether));

        vm.startBroadcast(pk);
        FloorTreasury floor = new FloorTreasury();
        SponsorCreditPool pool = new SponsorCreditPool(payable(address(floor)));
        MandateRegistry mandates = new MandateRegistry();

        if (seedFloor > 0) {
            floor.depositReserve{value: seedFloor}();
        }
        if (seedLine > 0 && borrower != address(0)) {
            pool.openLine{value: seedLine}(borrower, 200, 14 days);
        }
        vm.stopBroadcast();

        console.log("floor", address(floor));
        console.log("creditPool", address(pool));
        console.log("mandateRegistry", address(mandates));
    }
}
