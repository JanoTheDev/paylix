// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/MockUSDC.sol";
import "../src/PaymentVault.sol";
import "../src/SubscriptionManager.sol";

/**
 * Testnet deploy. Same shape as DeployMainnet, but the ownership handoff is
 * optional: set MULTISIG_OWNER to hand off, leave it unset to keep the
 * deployer EOA as owner (acceptable on a throwaway testnet only).
 * KEEPER_ADDRESS may equal RELAYER_ADDRESS. ACCEPTED_TOKENS is optional, a
 * comma-separated list of tokens to accept besides the new MockUSDC.
 */
contract DeployTestnet is Script {
    function run() external returns (PaymentVault vault, SubscriptionManager subs) {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address platformWallet = vm.envAddress("PLATFORM_WALLET");
        address relayer = vm.envAddress("RELAYER_ADDRESS");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        // Not envOr with the real type: that takes a value it cannot read for a missing one.
        address[] memory tokens = bytes(vm.envOr("ACCEPTED_TOKENS", string(""))).length == 0
            ? new address[](0)
            : vm.envAddress("ACCEPTED_TOKENS", ",");
        address multisig = bytes(vm.envOr("MULTISIG_OWNER", string(""))).length == 0
            ? address(0)
            : vm.envAddress("MULTISIG_OWNER");
        uint256 platformFee = 50;

        require(platformWallet != address(0), "PLATFORM_WALLET unset");
        require(relayer != address(0), "RELAYER_ADDRESS unset");
        require(keeper != address(0), "KEEPER_ADDRESS unset");
        for (uint256 i = 0; i < tokens.length; i++) {
            require(tokens[i].code.length > 0, "ACCEPTED_TOKENS: not a contract");
        }

        vm.startBroadcast(deployerKey);

        MockUSDC usdc = new MockUSDC();
        vault = new PaymentVault(platformWallet, platformFee);
        subs = new SubscriptionManager(platformWallet, platformFee);

        vault.setAcceptedToken(address(usdc), true);
        subs.setAcceptedToken(address(usdc), true);
        for (uint256 i = 0; i < tokens.length; i++) {
            vault.setAcceptedToken(tokens[i], true);
            subs.setAcceptedToken(tokens[i], true);
        }

        vault.setRelayer(relayer);
        subs.setRelayer(relayer);
        subs.setKeeper(keeper);

        if (multisig != address(0)) {
            vault.transferOwnership(multisig);
            subs.transferOwnership(multisig);
        }

        vm.stopBroadcast();

        require(vault.acceptedTokens(address(usdc)), "vault: USDC not accepted");
        require(subs.acceptedTokens(address(usdc)), "subs: USDC not accepted");
        require(vault.relayer() == relayer, "vault: relayer mismatch");
        require(subs.relayer() == relayer, "subs: relayer mismatch");
        require(subs.keeper() == keeper, "subs: keeper mismatch");
        require(vault.platformFee() == platformFee, "vault: platformFee mismatch");
        require(subs.platformFee() == platformFee, "subs: platformFee mismatch");
        if (multisig != address(0)) {
            require(vault.pendingOwner() == multisig, "vault: ownership handoff missing");
            require(subs.pendingOwner() == multisig, "subs: ownership handoff missing");
        }

        console.log("MockUSDC:", address(usdc));
        console.log("PaymentVault:", address(vault));
        console.log("SubscriptionManager:", address(subs));
        for (uint256 i = 0; i < tokens.length; i++) {
            console.log("Also accepted:", tokens[i]);
        }
        console.log("Relayer set to:", relayer);
        console.log("Keeper set to:", keeper);
        if (multisig != address(0)) {
            console.log("Ownership transfer PENDING to:", multisig);
        } else {
            console.log("WARNING: owner is the deployer EOA (MULTISIG_OWNER unset)");
        }
    }
}
