// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/SubscriptionManager.sol";
import "../src/MockUSDC.sol";
import "../src/interfaces/IPermit2.sol";
import "./stubs/Permit2Bytecode.sol";

/// Runs against the real Permit2 code, signatures and nonces included.
contract SubscriptionManagerPermit2Test is Test {
    SubscriptionManager public subs;
    MockUSDC public usdc;

    address public platformWallet = makeAddr("platform");
    address public merchant = makeAddr("merchant");
    address public relayer = makeAddr("relayer");

    uint256 public buyerPk = 0xB0B;
    address public buyer;

    address constant PERMIT2_ADDR = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    bytes32 permit2Domain;

    bytes32 public productId = keccak256("prod_pro");
    bytes32 public customerId = keccak256("cust_789");

    uint256 public constant MONTHLY = 30 days;
    uint256 public constant AMOUNT = 10e6;

    uint256 constant MAX_FEE_BPS = 50;

    bytes32 constant SUBSCRIPTION_INTENT_TYPEHASH = keccak256(
        "SubscriptionIntent(address buyer,address token,address merchant,uint256 amount,uint256 interval,bytes32 productId,bytes32 customerId,uint256 permitValue,uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline)"
    );

    function setUp() public {
        buyer = vm.addr(buyerPk);
        usdc = new MockUSDC();
        subs = new SubscriptionManager(platformWallet, 50);
        subs.setAcceptedToken(address(usdc), true);
        subs.setRelayer(relayer);

        vm.etch(PERMIT2_ADDR, PERMIT2_RUNTIME_CODE);
        permit2Domain = IPermit2(PERMIT2_ADDR).DOMAIN_SEPARATOR();

        // Buyer grants classic ERC-20 allowance to Permit2 once (mirrors real
        // Permit2 usage pattern — users approve Permit2 as spender of their
        // token once, then use Permit2 allowances per counterparty after).
        vm.prank(buyer);
        usdc.approve(PERMIT2_ADDR, type(uint256).max);

        usdc.mint(buyer, 100_000e6);
    }

    function _defaultParams(uint256 deadline)
        internal
        view
        returns (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps)
    {
        p = SubscriptionManager.CreateSubPermit2Params({
            token: address(usdc),
            buyer: buyer,
            merchant: merchant,
            amount: AMOUNT,
            interval: MONTHLY,
            productId: productId,
            customerId: customerId,
            maxFeeBps: MAX_FEE_BPS,
            deadline: deadline
        });
        ps = IPermit2.PermitSingle({
            details: IPermit2.PermitDetails({
                token: address(usdc),
                amount: uint160(AMOUNT * 1000),
                expiration: uint48(deadline + 365 days),
                nonce: 0
            }),
            spender: address(subs),
            sigDeadline: deadline
        });
    }

    function _signIntent(SubscriptionManager.CreateSubPermit2Params memory p, uint160 permitValue)
        internal
        view
        returns (bytes memory)
    {
        uint256 nonce = vm.randomUint();
        bytes32 structHash = keccak256(
            bytes.concat(
                abi.encode(
                    SUBSCRIPTION_INTENT_TYPEHASH,
                    p.buyer,
                    p.token,
                    p.merchant,
                    p.amount,
                    p.interval,
                    p.productId
                ),
                abi.encode(
                    p.customerId,
                    uint256(permitValue),
                    p.maxFeeBps,
                    subs.FLOW_PERMIT2(),
                    nonce,
                    p.deadline
                )
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", subs.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerPk, digest);
        return abi.encodePacked(r, s, v, nonce);
    }

    function _signPermit2(IPermit2.PermitSingle memory ps) internal view returns (bytes memory) {
        bytes32 details = keccak256(
            abi.encode(
                keccak256(
                    "PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"
                ),
                ps.details
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"
                ),
                details,
                ps.spender,
                ps.sigDeadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(buyerPk, keccak256(abi.encodePacked("\x19\x01", permit2Domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    /// The nonce Permit2 expects next from the buyer for this manager.
    function _permit2Nonce() internal view returns (uint48 nonce) {
        (,, nonce) = IPermit2(PERMIT2_ADDR).allowance(buyer, address(usdc), address(subs));
    }

    function _create() internal returns (uint256) {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        ps.details.nonce = _permit2Nonce();
        bytes memory intent = _signIntent(p, ps.details.amount);
        vm.prank(relayer);
        return subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function _expectCreateRevert(
        SubscriptionManager.CreateSubPermit2Params memory p,
        IPermit2.PermitSingle memory ps,
        string memory reason
    ) internal {
        bytes memory intent = _signIntent(p, ps.details.amount);
        bytes memory permitSig = _signPermit2(ps);
        vm.prank(relayer);
        vm.expectRevert(bytes(reason));
        subs.createSubscriptionWithPermit2(p, ps, permitSig, intent);
    }

    function _status(uint256 subId) internal view returns (SubscriptionManager.Status st) {
        (, , , , , , , , , st, ) = subs.subscriptions(subId);
    }

    function test_happy_path_creates_and_charges_first_cycle() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        uint256 subId = subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);

        assertEq(subId, 0);
        assertTrue(subs.isPermit2Subscription(subId));

        uint256 fee = (AMOUNT * 50) / 10000;
        assertEq(usdc.balanceOf(merchant), AMOUNT - fee);
        assertEq(usdc.balanceOf(platformWallet), fee);
    }

    function test_recurring_charge_after_interval_passes() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        uint256 subId = subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);

        vm.warp(block.timestamp + MONTHLY + 1);
        vm.prank(relayer);
        subs.chargeSubscription(subId);

        uint256 fee = (AMOUNT * 50) / 10000;
        assertEq(usdc.balanceOf(merchant), (AMOUNT - fee) * 2);
    }

    function test_reverts_when_non_relayer_calls() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(address(0xDEAD));
        vm.expectRevert("Only relayer");
        subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function test_reverts_on_spender_mismatch() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        ps.spender = address(0xBAD);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        vm.expectRevert("Permit2 spender mismatch");
        subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function test_reverts_on_token_mismatch() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        ps.details.token = address(0xABCD);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        vm.expectRevert("Permit2 token mismatch");
        subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function test_reverts_when_relayer_swaps_merchant() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);
        p.merchant = address(0xDEAD);

        vm.prank(relayer);
        vm.expectRevert("Invalid intent signature");
        subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function test_chargeSubscription_dispatches_to_permit2_path() public {
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        uint256 subId = subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);

        // Warp three intervals forward, charge three times.
        for (uint256 i = 0; i < 3; i++) {
            vm.warp(block.timestamp + MONTHLY + 1);
            vm.prank(relayer);
            subs.chargeSubscription(subId);
        }

        uint256 fee = (AMOUNT * 50) / 10000;
        assertEq(usdc.balanceOf(merchant), (AMOUNT - fee) * 4); // 1 create + 3 recurring
    }

    function test_reverts_when_gasless_paused() public {
        subs.setGaslessPaused(true);
        uint256 deadline = block.timestamp + 1 hours;
        (
            SubscriptionManager.CreateSubPermit2Params memory p,
            IPermit2.PermitSingle memory ps
        ) = _defaultParams(deadline);
        bytes memory intent = _signIntent(p, ps.details.amount);

        vm.prank(relayer);
        vm.expectRevert("Gasless paused");
        subs.createSubscriptionWithPermit2(p, ps, _signPermit2(ps), intent);
    }

    function test_second_subscription_of_the_same_buyer() public {
        assertEq(_create(), 0);
        assertEq(_permit2Nonce(), 1, "the next permit must carry nonce 1");
        assertEq(_create(), 1);
    }

    // ----- Terms that would fail at the second cycle are refused at the first -----

    function test_reverts_on_deadline_mismatch() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        ps.sigDeadline = p.deadline + 1;
        _expectCreateRevert(p, ps, "Permit2 deadline mismatch");
    }

    function test_reverts_when_allowance_is_below_the_amount() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        ps.details.amount = uint160(AMOUNT - 1);
        _expectCreateRevert(p, ps, "Permit2 allowance < amount");
    }

    function test_reverts_when_allowance_ends_before_the_next_charge() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        ps.details.expiration = uint48(block.timestamp + MONTHLY - 1);
        _expectCreateRevert(p, ps, "Permit2 expiration too short");
    }

    function test_reverts_on_amount_beyond_uint160() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        // Truncated to uint160 this would be a charge of 1.
        p.amount = uint256(type(uint160).max) + 2;
        ps.details.amount = type(uint160).max;
        _expectCreateRevert(p, ps, "Amount too large for Permit2");
    }

    // ----- Permit2.permit is public -----

    function test_creation_survives_a_front_run_permit() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        bytes memory intent = _signIntent(p, ps.details.amount);
        bytes memory permitSig = _signPermit2(ps);

        vm.prank(makeAddr("watcher"));
        IPermit2(PERMIT2_ADDR).permit(buyer, ps, permitSig);

        uint256 before = usdc.balanceOf(buyer);
        vm.prank(relayer);
        subs.createSubscriptionWithPermit2(p, ps, permitSig, intent);
        assertEq(usdc.balanceOf(buyer), before - AMOUNT);
    }

    function test_reverts_when_the_permit_fails_and_nothing_is_stored() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        ps.details.nonce = 5;
        _expectCreateRevert(p, ps, "Permit2 permit failed");
    }

    function test_reverts_when_the_permit_fails_and_the_stored_allowance_is_too_small() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        uint160 full = ps.details.amount;
        ps.details.amount = uint160(AMOUNT - 1);
        IPermit2(PERMIT2_ADDR).permit(buyer, ps, _signPermit2(ps));

        ps.details.amount = full;
        _expectCreateRevert(p, ps, "Permit2 permit failed");
    }

    function test_reverts_when_the_permit_fails_and_the_stored_allowance_ends_too_soon() public {
        (SubscriptionManager.CreateSubPermit2Params memory p, IPermit2.PermitSingle memory ps) =
            _defaultParams(block.timestamp + 1 hours);
        uint48 full = ps.details.expiration;
        ps.details.expiration = uint48(block.timestamp + MONTHLY - 1);
        IPermit2(PERMIT2_ADDR).permit(buyer, ps, _signPermit2(ps));

        ps.details.expiration = full;
        _expectCreateRevert(p, ps, "Permit2 permit failed");
    }

    // ----- Charges that cannot be paid -----

    function test_revoked_token_approval_goes_past_due_and_recovers() public {
        uint256 subId = _create();
        vm.prank(buyer);
        usdc.approve(PERMIT2_ADDR, 0);
        uint256 before = usdc.balanceOf(buyer);

        vm.warp(block.timestamp + MONTHLY);
        vm.prank(relayer);
        subs.chargeSubscription(subId);
        assertEq(uint8(_status(subId)), uint8(SubscriptionManager.Status.PastDue));
        assertEq(usdc.balanceOf(buyer), before);

        vm.prank(buyer);
        usdc.approve(PERMIT2_ADDR, type(uint256).max);
        vm.prank(relayer);
        subs.chargeSubscription(subId);
        assertEq(uint8(_status(subId)), uint8(SubscriptionManager.Status.Active));
        assertEq(usdc.balanceOf(buyer), before - AMOUNT);
    }

    function test_expired_permit2_allowance_goes_past_due() public {
        uint256 subId = _create();
        vm.warp(block.timestamp + 2 * 365 days);
        vm.prank(relayer);
        subs.chargeSubscription(subId);
        assertEq(uint8(_status(subId)), uint8(SubscriptionManager.Status.PastDue));
    }

    // ----- Features a Permit2 subscription cannot have -----

    function test_backup_payer_is_refused() public {
        uint256 subId = _create();
        SubscriptionManager.BackupPayerParams memory b = SubscriptionManager.BackupPayerParams({
            subscriptionId: subId,
            backup: makeAddr("backup"),
            authDeadline: block.timestamp,
            maxAmount: AMOUNT,
            consentDeadline: block.timestamp,
            permitValue: AMOUNT,
            permitDeadline: block.timestamp,
            v: 0,
            r: 0,
            s: 0
        });
        vm.prank(relayer);
        vm.expectRevert("Backup unsupported for Permit2 subs");
        subs.addSubscriptionBackupPayer(b, "", "");
    }

    function test_wallet_migration_is_refused() public {
        uint256 subId = _create();
        address next = makeAddr("next");
        vm.prank(buyer);
        subs.requestSubscriptionWalletUpdate(subId, next);
        vm.prank(next);
        vm.expectRevert("Migrate unsupported for Permit2 subs");
        subs.acceptSubscriptionWalletUpdate(subId);
    }
}
