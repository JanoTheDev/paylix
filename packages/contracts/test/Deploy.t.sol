// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../script/DeployMainnet.s.sol";
import "../script/DeployTestnet.s.sol";
import "../src/MockUSDC.sol";

/// One test on purpose: environment variables are shared by the whole process
/// and forge runs tests side by side.
contract DeployTest is Test {
    function test_deploy_scripts_configure_both_contracts() public {
        uint256 deployerKey = 0xD3;
        address relayer = makeAddr("relayer");
        address keeper = makeAddr("keeper");
        address multisig = makeAddr("multisig");
        MockUSDC usdc = new MockUSDC();
        MockUSDC extraA = new MockUSDC();
        MockUSDC extraB = new MockUSDC();
        vm.setEnv("DEPLOYER_PRIVATE_KEY", vm.toString(bytes32(deployerKey)));
        vm.setEnv("PLATFORM_WALLET", vm.toString(makeAddr("platform")));
        vm.setEnv("RELAYER_ADDRESS", vm.toString(relayer));
        vm.setEnv("KEEPER_ADDRESS", vm.toString(keeper));
        vm.setEnv("USDC_ADDRESS", vm.toString(address(usdc)));
        vm.setEnv("MULTISIG_OWNER", vm.toString(multisig));

        (PaymentVault vault, SubscriptionManager subs) = new DeployMainnet().run();
        assertTrue(vault.acceptedTokens(address(usdc)));
        assertFalse(vault.acceptedTokens(address(extraA)), "nothing extra unless asked");

        vm.setEnv(
            "ACCEPTED_TOKENS",
            string.concat(vm.toString(address(extraA)), ",", vm.toString(address(extraB)))
        );
        (vault, subs) = new DeployMainnet().run();
        _check(vault, subs, relayer, keeper, multisig, extraA, extraB);
        assertTrue(subs.acceptedTokens(address(usdc)));

        (vault, subs) = new DeployTestnet().run();
        _check(vault, subs, relayer, keeper, multisig, extraA, extraB);

        // A mistyped token must stop the deployment, not end up accepted.
        vm.setEnv("ACCEPTED_TOKENS", vm.toString(makeAddr("typo")));
        DeployMainnet mainnet = new DeployMainnet();
        vm.expectRevert("ACCEPTED_TOKENS: not a contract");
        mainnet.run();
        vm.setEnv("ACCEPTED_TOKENS", string.concat(vm.toString(address(extraA)), ","));
        vm.expectRevert();
        mainnet.run();
        vm.setEnv("ACCEPTED_TOKENS", "");
        (vault,) = mainnet.run();
        assertFalse(vault.acceptedTokens(address(extraA)), "blank means none");

        DeployTestnet testnet = new DeployTestnet();
        vm.setEnv("MULTISIG_OWNER", "0x1234");
        vm.expectRevert();
        testnet.run();
        vm.setEnv("MULTISIG_OWNER", "");
        (vault,) = testnet.run();
        assertEq(vault.owner(), vm.addr(deployerKey), "blank keeps the deployer");
    }

    function _check(
        PaymentVault vault,
        SubscriptionManager subs,
        address relayer,
        address keeper,
        address multisig,
        MockUSDC extraA,
        MockUSDC extraB
    ) internal view {
        assertEq(vault.relayer(), relayer);
        assertEq(subs.relayer(), relayer);
        assertEq(subs.keeper(), keeper);
        assertEq(vault.pendingOwner(), multisig);
        assertEq(subs.pendingOwner(), multisig);
        assertTrue(vault.acceptedTokens(address(extraA)) && vault.acceptedTokens(address(extraB)));
        assertTrue(subs.acceptedTokens(address(extraA)) && subs.acceptedTokens(address(extraB)));
    }
}
