// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {BurnCredit} from "../src/BurnCredit.sol";
import {StipendStake} from "../src/StipendStake.sol";
import {StipendVault} from "../src/StipendVault.sol";

contract DeployTokenomics is Script {
    address constant STIPEND_TOKEN = 0x3972Cc8817646f3E516e83ec904F554cD64CB69f;
    address payable constant KEEPER_TREASURY = payable(0x2335429aff3a41a18667E6F3539497cA458f7a5B);
    address constant VAULT = 0xb8065d3894C6c0511458628c814acfC66758C562;

    function run() external {
        string memory rawKey = vm.envString("PRIVATE_KEY");
        uint256 pk = bytes(rawKey).length >= 2 && bytes(rawKey)[0] == "0" && bytes(rawKey)[1] == "x"
            ? vm.parseUint(rawKey)
            : vm.parseUint(string.concat("0x", rawKey));

        vm.startBroadcast(pk);
        BurnCredit burnCredit = new BurnCredit(STIPEND_TOKEN);
        StipendStake stakeVault = new StipendStake(STIPEND_TOKEN, KEEPER_TREASURY);

        // Raise StipendVault maxAdvanceBps from 100 (1%) to 300 (3%) so staked $STIPEND tiers
        // can unlock 2x-3x day-one advances on-chain (maxRateAge=3h, userCap=1000, totalCap=10000).
        StipendVault v = StipendVault(VAULT);
        v.setParams(v.maxRateAge(), 300, v.userCap(), v.totalCap());
        vm.stopBroadcast();

        console.log("burnCredit", address(burnCredit));
        console.log("stakeVault", address(stakeVault));
    }
}
