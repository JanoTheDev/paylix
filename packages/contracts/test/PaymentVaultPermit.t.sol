// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/PaymentVault.sol";
import "../src/MockUSDC.sol";

contract PaymentVaultPermitTest is Test {
    PaymentVault public vault;
    MockUSDC public usdc;

    address public owner = makeAddr("owner");
    address public platformWallet = makeAddr("platform");
    address public merchant = makeAddr("merchant");
    address public relayer = makeAddr("relayer");
    address public attacker = makeAddr("attacker");

    // Buyer is derived from a private key so we can sign permits + intents
    uint256 public buyerPrivateKey = 0xA11CE;
    address public buyer = vm.addr(buyerPrivateKey);

    uint256 public otherPrivateKey = 0xB0B;

    bytes32 public productId = keccak256("prod_123");
    bytes32 public customerId = keccak256("cust_456");

    /// Fee ceiling the buyer signs. Equals the deployed platformFee, so any
    /// owner-side raise voids outstanding signatures (SC-03).
    uint256 public constant MAX_FEE_BPS = 50;

    bytes32 private constant PAYMENT_INTENT_TYPEHASH = keccak256(
        "PaymentIntent(address buyer,address token,address merchant,uint256 amount,bytes32 productId,bytes32 customerId,uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline)"
    );

    function setUp() public {
        usdc = new MockUSDC();
        vm.startPrank(owner);
        vault = new PaymentVault(platformWallet, 50);
        vault.setAcceptedToken(address(usdc), true);
        vault.setRelayer(relayer);
        vm.stopPrank();

        usdc.mint(buyer, 10000e6);
    }

    // ----- Happy path -----

    function test_createPaymentWithPermit_success() public {
        uint256 amount = 1000e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vault.createPaymentWithPermit(d, permitSig, intentSig);

        uint256 fee = (amount * 50) / 10000;
        assertEq(usdc.balanceOf(merchant), amount - fee, "merchant received amount - fee");
        assertEq(usdc.balanceOf(platformWallet), fee, "platform received fee");
        assertEq(usdc.balanceOf(buyer), 10000e6 - amount, "buyer balance decreased");
        assertTrue(vault.intentNonceUsed(buyer, _nonceOf(intentSig)), "nonce burned");
    }

    function test_createPaymentWithPermit_emits_event_with_buyer_as_payer() public {
        uint256 amount = 500e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        uint256 fee = (amount * 50) / 10000;

        vm.expectEmit(true, true, true, true);
        emit PaymentVault.PaymentReceived(
            buyer, merchant, address(usdc), amount, fee, productId, customerId, block.timestamp
        );

        vm.prank(relayer);
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    // ----- Authorization -----

    function test_reverts_when_not_relayer() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(makeAddr("random"));
        vm.expectRevert("Only relayer");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_when_buyer_calls_directly() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(buyer);
        vm.expectRevert("Only relayer");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    // ----- Validation -----

    function test_reverts_on_zero_amount() public {
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, 0, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(100e6, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vm.expectRevert("Amount must be > 0");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_on_zero_merchant() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), address(0), amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vm.expectRevert("Invalid merchant");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_on_zero_buyer() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        d.buyer = address(0);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);

        vm.prank(relayer);
        vm.expectRevert("Invalid buyer");
        vault.createPaymentWithPermit(d, permitSig, "");
    }

    function test_reverts_on_unaccepted_token() public {
        MockUSDC otherToken = new MockUSDC();
        otherToken.mint(buyer, 1000e6);
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(otherToken), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermitForToken(otherToken, amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vm.expectRevert("Token not accepted");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_when_intent_deadline_differs_from_permit_deadline() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        // Permit signed for a different deadline than the intent commits to.
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline + 1);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vm.expectRevert("Deadline mismatch");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    // ----- PaymentIntent: the whole point of this file -----

    function test_reverts_if_relayer_swaps_merchant() public {
        // Buyer signs for `merchant`, relayer tries to route to `attacker`.
        // This is the vulnerability the PaymentIntent binding fixes.
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        d.merchant = attacker;

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        vault.createPaymentWithPermit(d, permitSig, intentSig);

        assertEq(usdc.balanceOf(attacker), 0, "attacker received nothing");
    }

    function test_reverts_if_relayer_swaps_amount() public {
        uint256 signedAmount = 100e6;
        uint256 tamperedAmount = 9999e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, signedAmount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(tamperedAmount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        d.amount = tamperedAmount;

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_if_relayer_lowers_signed_fee_ceiling() public {
        // maxFeeBps is part of the digest — the relayer cannot present a
        // different ceiling than the buyer signed.
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        d.maxFeeBps = 1000;

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_on_signature_by_non_buyer() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        // Signed by someone other than buyer
        bytes memory intentSig = _signIntent(d, otherPrivateKey);

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function test_reverts_on_replayed_intent() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vault.createPaymentWithPermit(d, permitSig, intentSig);

        // The permit is fresh, only the intent is used a second time.
        PaymentVault.PermitSig memory permitSig2 = _signPermit(amount, deadline);
        vm.prank(relayer);
        vm.expectRevert("Intent nonce used");
        vault.createPaymentWithPermit(d, permitSig2, intentSig);
    }

    function test_reverts_on_expired_deadline() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.warp(deadline + 1);

        vm.prank(relayer);
        vm.expectRevert("Intent expired");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    /// Two checkouts signed side by side settle in any order.
    function test_intents_settle_in_any_order() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        bytes memory first = _signIntentWithNonce(d, 0, buyerPrivateKey);
        bytes memory second = _signIntentWithNonce(d, type(uint256).max, buyerPrivateKey);

        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        vm.prank(relayer);
        vault.createPaymentWithPermit(d, permitSig, second);
        assertTrue(vault.intentNonceUsed(buyer, type(uint256).max));
        assertFalse(vault.intentNonceUsed(buyer, 0));

        permitSig = _signPermit(amount, deadline);
        vm.prank(relayer);
        vault.createPaymentWithPermit(d, permitSig, first);
        assertTrue(vault.intentNonceUsed(buyer, 0));
        assertFalse(vault.intentNonceUsed(merchant, 0), "nonces are per signer");
        assertEq(usdc.balanceOf(buyer), 10000e6 - 2 * amount);
    }

    /// The relayer attaches the nonce, so it must not be able to pick another.
    function test_reverts_when_relayer_swaps_the_nonce() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        bytes memory intentSig = _signIntentWithNonce(d, 7, buyerPrivateKey);
        intentSig[96] = bytes1(uint8(8));

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    function testFuzz_reverts_on_any_other_signature_length(uint8 length) public {
        vm.assume(length != 97);
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, 1e6, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(1e6, deadline);

        vm.prank(relayer);
        vm.expectRevert("Bad intent signature length");
        vault.createPaymentWithPermit(d, permitSig, new bytes(length));
    }

    function test_getIntentNonce_is_unused_and_changes_every_block() public {
        uint256 nonce = vault.getIntentNonce(buyer);
        assertFalse(vault.intentNonceUsed(buyer, nonce));
        assertTrue(nonce != vault.getIntentNonce(merchant), "differs by buyer");
        vm.roll(block.number + 1);
        assertTrue(nonce != vault.getIntentNonce(buyer), "differs by block");
    }

    function test_version() public view {
        assertEq(vault.version(), "2");
    }

    // ----- Permit edge cases -----

    function test_tampered_permit_signature_reverts() public {
        uint256 amount = 100e6;
        uint256 deadline = block.timestamp + 1 hours;
        PaymentVault.PaymentIntentData memory d = _data(address(usdc), merchant, amount, deadline);
        PaymentVault.PermitSig memory permitSig = _signPermit(amount, deadline);
        permitSig.r = bytes32(uint256(permitSig.r) + 1);

        bytes memory intentSig = _signIntent(d, buyerPrivateKey);

        vm.prank(relayer);
        vm.expectRevert();
        vault.createPaymentWithPermit(d, permitSig, intentSig);
    }

    // ----- Helpers -----

    /// The nonce sits behind the 65-byte signature.
    function _nonceOf(bytes memory intentSig) internal pure returns (uint256 nonce) {
        assembly {
            nonce := mload(add(intentSig, 97))
        }
    }

    function _data(address token, address merchant_, uint256 amount, uint256 deadline)
        internal
        view
        returns (PaymentVault.PaymentIntentData memory)
    {
        return PaymentVault.PaymentIntentData({
            buyer: buyer,
            token: token,
            merchant: merchant_,
            amount: amount,
            productId: productId,
            customerId: customerId,
            maxFeeBps: MAX_FEE_BPS,
            deadline: deadline
        });
    }

    function _signPermit(uint256 value, uint256 deadline)
        internal
        view
        returns (PaymentVault.PermitSig memory)
    {
        return _signPermitForToken(usdc, value, deadline);
    }

    function _signPermitForToken(MockUSDC token, uint256 value, uint256 deadline)
        internal
        view
        returns (PaymentVault.PermitSig memory sig)
    {
        bytes32 PERMIT_TYPEHASH = keccak256(
            "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
        );
        uint256 nonce = token.nonces(buyer);
        bytes32 structHash = keccak256(
            abi.encode(PERMIT_TYPEHASH, buyer, address(vault), value, nonce, deadline)
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerPrivateKey, digest);
        sig = PaymentVault.PermitSig({deadline: deadline, v: v, r: r, s: s});
    }

    function _signIntent(PaymentVault.PaymentIntentData memory d, uint256 signerKey)
        internal
        view
        returns (bytes memory)
    {
        return _signIntentWithNonce(d, vm.randomUint(), signerKey);
    }

    function _signIntentWithNonce(
        PaymentVault.PaymentIntentData memory d,
        uint256 nonce,
        uint256 signerKey
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                PAYMENT_INTENT_TYPEHASH,
                d.buyer,
                d.token,
                d.merchant,
                d.amount,
                d.productId,
                d.customerId,
                d.maxFeeBps,
                vault.FLOW_EIP2612(),
                nonce,
                d.deadline
            )
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", vault.domainSeparator(), structHash)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        return abi.encodePacked(r, s, v, nonce);
    }
}
