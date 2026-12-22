// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/SubscriptionManager.sol";
import "../src/MockUSDC.sol";

/// Who may charge, how a failed payment recovers, what happens to periods
/// nobody charged, and how much a relayer key can cancel.
contract SubscriptionManagerRecoveryTest is Test {
    SubscriptionManager public subs;
    MockUSDC public usdc;

    address public owner = makeAddr("owner");
    address public platformWallet = makeAddr("platform");
    address public merchant = makeAddr("merchant");
    address public subscriber = makeAddr("subscriber");
    address public relayer = makeAddr("relayer");
    address public keeper = makeAddr("keeper");

    uint256 public constant MONTHLY = 30 days;
    uint256 public constant AMOUNT = 10e6;

    function setUp() public {
        usdc = new MockUSDC();
        vm.startPrank(owner);
        subs = new SubscriptionManager(platformWallet, 50);
        subs.setAcceptedToken(address(usdc), true);
        subs.setRelayer(relayer);
        subs.setKeeper(keeper);
        vm.stopPrank();

        usdc.mint(subscriber, 1000e6);
        vm.prank(subscriber);
        usdc.approve(address(subs), type(uint256).max);
        vm.warp(1_800_000_000);
    }

    // ----- Keeper -----

    function test_keeper_charges() public {
        uint256 id = _create();
        vm.warp(block.timestamp + MONTHLY);
        _charge(keeper, id);
        assertEq(_charged(id), 2 * AMOUNT);
    }

    function test_keeper_can_neither_create_nor_cancel() public {
        uint256 id = _create();
        SubscriptionManager.CreateSubPermitParams memory p;
        SubscriptionManager.CreateSubPermitDiscountParams memory d;
        SubscriptionManager.CreateSubPermit2Params memory p2;
        IPermit2.PermitSingle memory ps;
        SubscriptionManager.BackupPayerParams memory b;

        vm.startPrank(keeper);
        vm.expectRevert("Only relayer");
        subs.createSubscriptionWithPermit(p, "");
        vm.expectRevert("Only relayer");
        subs.createSubscriptionWithPermitDiscount(d, "");
        vm.expectRevert("Only relayer");
        subs.createSubscriptionWithPermit2(p2, ps, "", "");
        vm.expectRevert("Only relayer");
        subs.addSubscriptionBackupPayer(b, "", "");
        vm.expectRevert("Only relayer");
        subs.cancelSubscriptionByRelayerForSubscriber(id, subscriber);
        vm.expectRevert("Only relayer");
        subs.cancelSubscriptionByRelayerForMerchant(id, merchant);
        vm.expectRevert("Only relayer");
        subs.holdSubscription(id);
        vm.expectRevert("Not authorized");
        subs.cancelSubscription(id);
        vm.stopPrank();
    }

    function test_replaced_keeper_can_no_longer_charge() public {
        uint256 id = _create();
        address next = makeAddr("next keeper");
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.KeeperUpdated(keeper, next);
        vm.prank(owner);
        subs.setKeeper(next);

        vm.warp(block.timestamp + MONTHLY);
        vm.prank(keeper);
        vm.expectRevert("Not authorized to charge");
        subs.chargeSubscription(id);
        _charge(next, id);
    }

    // ----- Past due -----

    function test_past_due_recovers_with_exactly_one_payment() public {
        uint256 id = _create();
        uint256 due = block.timestamp + MONTHLY;
        uint256 money = _starve();
        vm.warp(due);
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.SubscriptionPastDue(id, subscriber, merchant);
        _charge(keeper, id);
        assertEq(_charged(id), AMOUNT, "nothing taken");

        _refill(money);
        vm.warp(due + 3 days);
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.SubscriptionReactivated(id);
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.PaymentReceived(
            id, subscriber, merchant, address(usdc), AMOUNT, AMOUNT / 200, block.timestamp
        );
        _charge(keeper, id);

        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Active));
        assertEq(usdc.balanceOf(subscriber), money - AMOUNT);
        assertEq(_next(id), due + MONTHLY, "the billing day stays");
        vm.prank(keeper);
        vm.expectRevert("Not due yet");
        subs.chargeSubscription(id);
    }

    function test_relayer_can_recover_too() public {
        (uint256 id, uint256 money) = _pastDue();
        _refill(money);
        _charge(relayer, id);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Active));
    }

    function test_merchant_and_subscriber_cannot_charge_past_due() public {
        (uint256 id, uint256 money) = _pastDue();
        _refill(money);
        vm.prank(merchant);
        vm.expectRevert("Not active");
        subs.chargeSubscription(id);
        vm.prank(subscriber);
        vm.expectRevert("Not active");
        subs.chargeSubscription(id);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert("Not authorized to charge");
        subs.chargeSubscription(id);
    }

    function test_failed_retry_changes_nothing_and_is_silent() public {
        (uint256 id,) = _pastDue();
        uint256 next = _next(id);
        vm.recordLogs();
        _charge(keeper, id);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.PastDue));
        assertEq(_next(id), next);
        assertEq(_charged(id), AMOUNT);
    }

    function test_cancelled_while_past_due_stays_cancelled() public {
        (uint256 id, uint256 money) = _pastDue();
        vm.prank(subscriber);
        subs.cancelSubscription(id);
        _refill(money);
        vm.prank(keeper);
        vm.expectRevert("Not active");
        subs.chargeSubscription(id);
    }

    function test_past_due_subscription_can_move_to_a_funded_wallet() public {
        (uint256 id, uint256 money) = _pastDue();
        address next = makeAddr("next wallet");
        usdc.mint(next, money);
        vm.prank(next);
        usdc.approve(address(subs), type(uint256).max);

        vm.prank(subscriber);
        subs.requestSubscriptionWalletUpdate(id, next);
        vm.prank(next);
        subs.acceptSubscriptionWalletUpdate(id);
        _charge(keeper, id);
        assertEq(usdc.balanceOf(next), money - AMOUNT);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Active));
    }

    // ----- Missed periods -----

    function test_missed_periods_are_waived() public {
        uint256 id = _create();
        uint256 due = block.timestamp + MONTHLY;
        vm.warp(due + 5 * MONTHLY + 1);
        vm.startPrank(merchant);
        subs.chargeSubscription(id);
        assertEq(_next(id), block.timestamp + MONTHLY);
        vm.expectRevert("Not due yet");
        subs.chargeSubscription(id);
        vm.stopPrank();
        assertEq(_charged(id), 2 * AMOUNT, "creation plus one");
    }

    /// Exactly one interval late, the old date plus one interval is now: kept
    /// as it is, the same block could be charged twice.
    function test_exactly_one_interval_late_is_charged_once() public {
        uint256 id = _create();
        vm.warp(block.timestamp + 2 * MONTHLY);
        _charge(keeper, id);
        assertEq(_next(id), block.timestamp + MONTHLY);
        vm.prank(keeper);
        vm.expectRevert("Not due yet");
        subs.chargeSubscription(id);
    }

    function testFuzz_a_late_charge_is_never_followed_by_another_at_once(
        uint256 interval,
        uint256 late
    ) public {
        interval = bound(interval, 1, 3650 days);
        late = bound(late, 0, 36500 days);
        vm.prank(subscriber);
        uint256 id = subs.createSubscription(address(usdc), merchant, AMOUNT, interval, "p", "c");
        vm.warp(block.timestamp + interval + late);
        _charge(keeper, id);
        uint256 next = _next(id);
        assertGt(next, block.timestamp);
        assertLe(next, block.timestamp + interval);
    }

    // ----- Relayer cancels -----

    function test_relayer_cancels_stop_at_the_daily_limit() public {
        vm.prank(owner);
        subs.setRelayerCancelLimit(2);
        uint256[] memory ids = new uint256[](5);
        for (uint256 i = 0; i < 5; i++) {
            ids[i] = _create();
        }

        vm.startPrank(relayer);
        subs.cancelSubscriptionByRelayerForSubscriber(ids[0], subscriber);
        // A cancel that reverts does not use up the limit.
        vm.expectRevert("Not the merchant");
        subs.cancelSubscriptionByRelayerForMerchant(ids[1], subscriber);
        subs.cancelSubscriptionByRelayerForMerchant(ids[1], merchant);
        vm.expectRevert("Relayer cancel limit");
        subs.cancelSubscriptionByRelayerForSubscriber(ids[2], subscriber);
        vm.expectRevert("Relayer cancel limit");
        subs.cancelSubscriptionByRelayerForMerchant(ids[2], merchant);
        vm.stopPrank();

        // The people themselves are never held back.
        vm.prank(subscriber);
        subs.cancelSubscription(ids[2]);
        vm.prank(merchant);
        subs.cancelSubscription(ids[3]);

        vm.warp(block.timestamp + 1 days);
        vm.prank(relayer);
        subs.cancelSubscriptionByRelayerForSubscriber(ids[4], subscriber);
    }

    /// A merchant uses up the limit, so that a customer's cancel cannot land,
    /// and then tries to charge that customer.
    function test_used_up_limit_does_not_let_the_merchant_charge_a_leaving_customer() public {
        vm.prank(owner);
        subs.setRelayerCancelLimit(1);
        uint256 bait = _create();
        uint256 id = _create();
        vm.warp(block.timestamp + MONTHLY);
        vm.startPrank(relayer);
        subs.cancelSubscriptionByRelayerForMerchant(bait, merchant);
        vm.expectRevert("Relayer cancel limit");
        subs.cancelSubscriptionByRelayerForSubscriber(id, subscriber);
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.SubscriptionHeld(id);
        subs.holdSubscription(id);
        vm.stopPrank();

        vm.prank(merchant);
        vm.expectRevert("Not active");
        subs.chargeSubscription(id);
        assertEq(_charged(id), AMOUNT);

        vm.warp(block.timestamp + 1 days);
        vm.prank(relayer);
        subs.cancelSubscriptionByRelayerForSubscriber(id, subscriber);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Cancelled));
    }

    /// A stolen relayer key can hold every subscription and ends none.
    function test_hold_is_undone_by_the_next_charge_and_collects_nothing_early() public {
        uint256 id = _create();
        vm.prank(relayer);
        subs.holdSubscription(id);
        vm.prank(keeper);
        vm.expectRevert("Not due yet");
        subs.chargeSubscription(id);

        vm.warp(block.timestamp + MONTHLY);
        _charge(keeper, id);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Active));
        assertEq(_charged(id), 2 * AMOUNT);
    }

    function test_hold_needs_the_relayer_and_an_active_subscription() public {
        uint256 id = _create();
        vm.prank(merchant);
        vm.expectRevert("Only relayer");
        subs.holdSubscription(id);

        vm.prank(subscriber);
        subs.cancelSubscription(id);
        vm.startPrank(relayer);
        vm.expectRevert("Not active");
        subs.holdSubscription(id);
        vm.expectRevert("Not active");
        subs.holdSubscription(id + 1);
        vm.stopPrank();
    }

    function test_owner_can_stop_relayer_cancels() public {
        uint256 id = _create();
        vm.expectEmit(true, true, true, true);
        emit SubscriptionManager.RelayerCancelLimitUpdated(100, 0);
        vm.prank(owner);
        subs.setRelayerCancelLimit(0);
        vm.prank(relayer);
        vm.expectRevert("Relayer cancel limit");
        subs.cancelSubscriptionByRelayerForSubscriber(id, subscriber);
    }

    /// Pausing gasless creation retires a deployment; its subscribers must
    /// still be able to leave without gas.
    function test_relayer_cancels_work_while_gasless_is_paused() public {
        uint256 id = _create();
        vm.prank(owner);
        subs.setGaslessPaused(true);
        vm.prank(relayer);
        subs.cancelSubscriptionByRelayerForSubscriber(id, subscriber);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.Cancelled));
    }

    // ----- Helpers -----

    function _create() internal returns (uint256) {
        vm.prank(subscriber);
        return subs.createSubscription(address(usdc), merchant, AMOUNT, MONTHLY, "p", "c");
    }

    function _charge(address by, uint256 id) internal {
        vm.prank(by);
        subs.chargeSubscription(id);
    }

    /// Takes the subscriber's money away and says how much it was.
    function _starve() internal returns (uint256 money) {
        money = usdc.balanceOf(subscriber);
        vm.prank(subscriber);
        usdc.transfer(owner, money);
    }

    function _refill(uint256 money) internal {
        vm.prank(owner);
        usdc.transfer(subscriber, money);
    }

    function _pastDue() internal returns (uint256 id, uint256 money) {
        id = _create();
        money = _starve();
        vm.warp(block.timestamp + MONTHLY);
        _charge(keeper, id);
        assertEq(uint8(_status(id)), uint8(SubscriptionManager.Status.PastDue));
    }

    function _status(uint256 id) internal view returns (SubscriptionManager.Status st) {
        (, , , , , , , , , st, ) = subs.subscriptions(id);
    }

    function _next(uint256 id) internal view returns (uint256 next) {
        (, , , , , next, , , , , ) = subs.subscriptions(id);
    }

    function _charged(uint256 id) internal view returns (uint256 charged) {
        (, , , , , , , , , , charged) = subs.subscriptions(id);
    }
}
