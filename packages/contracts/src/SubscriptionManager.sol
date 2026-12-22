// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import "./IntentNonces.sol";
import "./interfaces/IPermit2.sol";

/// @title SubscriptionManager
/// @notice Non-custodial recurring USDC billing with keeper-driven charges.
///         Supports direct and gasless (relayer + permit) subscription creation,
///         automatic past-due handling, and subscriber wallet migration.
/// @dev Like PaymentVault, this contract never holds token balances — all
///      transfers are direct buyer-to-merchant via safeTransferFrom.
contract SubscriptionManager is Ownable2Step, ReentrancyGuard, Pausable, IntentNonces {
    using SafeERC20 for IERC20;

    // ---- EIP-712 SubscriptionIntent ----
    // Binds the subscriber's signature to the exact merchant/token/amount/interval/
    // etc. so a compromised relayer cannot redirect a signed permit to a different
    // subscription merchant. The nonce is single-use, see IntentNonces.
    //
    // `maxFeeBps` is the highest platform fee the subscriber agreed to. It is
    // stored per subscription and clamps the fee on every future charge, so an
    // owner fee raise can never reprice a live subscription (SC-03).
    //
    // `flow` binds the intent to the settlement mechanism the buyer's wallet
    // actually presented (SC-23). Without it a relayer holding an intent signed
    // for the Permit2 flow could settle it through the EIP-2612 flow against a
    // residual allowance.
    bytes32 private constant SUBSCRIPTION_INTENT_TYPEHASH = keccak256(
        "SubscriptionIntent(address buyer,address token,address merchant,uint256 amount,uint256 interval,bytes32 productId,bytes32 customerId,uint256 permitValue,uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline)"
    );

    /// @notice Settlement flow identifiers bound into every signed intent.
    uint8 public constant FLOW_EIP2612 = 1;
    uint8 public constant FLOW_PERMIT2 = 2;

    // Extended intent used by createSubscriptionWithPermitDiscount. Adds the
    // discount amount and cycle count so "once" / "repeating" coupon shapes
    // can be encoded on-chain at subscription creation without a dual-permit
    // checkout flow. A buyer signing this intent commits to being charged
    // `amount - discountAmount` for the first `discountCyclesRemaining`
    // charges, then `amount` every cycle after.
    bytes32 private constant SUBSCRIPTION_INTENT_DISCOUNT_TYPEHASH = keccak256(
        "SubscriptionIntentDiscount(address buyer,address token,address merchant,uint256 amount,uint256 interval,bytes32 productId,bytes32 customerId,uint256 permitValue,uint256 discountAmount,uint256 discountCycles,uint256 maxFeeBps,uint8 flow,uint256 nonce,uint256 deadline)"
    );

    // BackupPayerAuth is signed by the primary subscriber to authorize a
    // specific address as a fallback payer for their subscription.
    bytes32 private constant BACKUP_PAYER_AUTH_TYPEHASH = keccak256(
        "BackupPayerAuth(uint256 subscriptionId,address backup,uint256 nonce,uint256 deadline)"
    );

    // BackupPayerConsent is signed by the *backup wallet itself*. Without it an
    // EIP-2612 permit was the only thing standing between an attacker-authored
    // subscription and any wallet with a standing allowance — and the permit was
    // swallowed by a try/catch, so it stood for nothing (SC-01). An allowance is
    // not consent to fund subscription N; this signature is. It binds the
    // subscription id, the primary subscriber, the token, and a per-charge cap.
    bytes32 private constant BACKUP_PAYER_CONSENT_TYPEHASH = keccak256(
        "BackupPayerConsent(uint256 subscriptionId,address subscriber,address token,uint256 maxAmount,uint256 nonce,uint256 deadline)"
    );

    /// @notice Hard ceiling on the platform fee, in basis points (10%).
    uint256 public constant MAX_PLATFORM_FEE_BPS = 1000;

    /// @notice Per-subscription discount state set at creation and
    ///         decremented on each charge. Declared as a side struct so the
    ///         existing `Subscription` layout is untouched.
    struct SubscriptionDiscount {
        uint256 discountAmount;
        uint256 discountCyclesRemaining;
    }

    /// @dev `None` MUST stay the zero value. Any unwritten `subscriptions[id]`
    /// slot decodes as `status = None`, so a nonexistent id can never pass an
    /// `== Status.Active` check (SC-05).
    ///
    /// There is deliberately no `Expired` member: nothing in this contract ever
    /// assigned it, and a declared-but-unreachable state misleads off-chain
    /// decoders into modelling an expiry mechanism that does not exist (SC-21).
    enum Status { None, Active, PastDue, Cancelled }

    struct Subscription {
        address subscriber;
        address merchant;
        address token;
        uint256 amount;
        uint256 interval;
        uint256 nextChargeDate;
        bytes32 productId;
        bytes32 customerId;
        uint256 createdAt;
        Status status;
        uint256 totalCharged;
    }

    address public platformWallet;
    uint256 public platformFee;
    mapping(address => bool) public acceptedTokens;
    uint256 public nextSubscriptionId;
    mapping(uint256 => Subscription) public subscriptions;
    mapping(uint256 => address) public pendingWalletUpdates;
    address public relayer;
    bool public gaslessPaused;

    /// @notice May charge due subscriptions and nothing else, so the process
    ///         that renews subscriptions does not need the relayer key.
    address public keeper;

    /// @notice How many subscriptions the relayer may cancel per UTC day.
    ///         Bounds what a stolen relayer key can end before the owner reacts.
    ///         Zero stops relayer cancels; subscribers and merchants can always
    ///         cancel themselves.
    uint256 public relayerCancelLimit = 100;

    /// @notice Relayer cancels so far, by UTC day (`block.timestamp / 1 days`).
    mapping(uint256 day => uint256 count) public relayerCancels;

    /// @dev Set by createSubscriptionWithPermitDiscount only.
    mapping(uint256 => SubscriptionDiscount) public subscriptionDiscounts;

    /// @dev Per-subscription ordered list of fallback payer addresses. When
    /// the primary subscriber runs out of USDC balance/allowance,
    /// _selectPayer walks this list and pulls from the first
    /// wallet that can cover the charge.
    // slither-disable-next-line uninitialized-state
    mapping(uint256 => address[]) public subscriptionBackups;
    uint256 public constant MAX_BACKUP_PAYERS = 5;

    // Permit2 canonical deployment. Same address on every EVM chain Paylix
    // supports. Used for the AllowanceTransfer recurring-charge path.
    IPermit2 public constant PERMIT2 = IPermit2(0x000000000022D473030F116dDEE9F6B43aC78BA3);

    /// @dev Subscriptions created via createSubscriptionWithPermit2. The
    /// buyer pre-granted Permit2 allowance; chargeSubscription dispatches
    /// to `_settleViaPermit2` for these instead of the ERC20-allowance path.
    mapping(uint256 => bool) public isPermit2Subscription;

    /// @dev Fee ceiling (bps) the subscriber signed at creation. Every charge
    /// clamps `platformFee` to this value.
    mapping(uint256 => uint256) public subscriptionMaxFeeBps;

    /// @dev Per-charge cap the backup wallet consented to, keyed by
    /// (subscriptionId, backup). Zero means "not an authorized backup".
    mapping(uint256 => mapping(address => uint256)) public backupPayerMaxAmount;

    /// @dev Nonce counter for BackupPayerConsent signatures.
    mapping(address => uint256) public backupConsentNonces;

    /// @dev Nonce counter for BackupPayerAuth signatures.
    mapping(address => uint256) public backupAuthNonces;

    event SubscriptionCreated(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 interval, bytes32 productId, bytes32 customerId);
    event SubscriptionTermsSet(uint256 indexed subscriptionId, uint256 discountAmount, uint256 discountCycles, bool isPermit2, uint256 maxFeeBps);
    event SubscriptionDiscountConsumed(uint256 indexed subscriptionId, uint256 remaining);
    event PaymentReceived(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant, address token, uint256 amount, uint256 fee, uint256 timestamp);
    /// @dev Emitted in addition to PaymentReceived when a backup wallet, not the
    /// subscriber, funded the cycle. PaymentReceived always carries the
    /// subscription's subscriber in its indexed slot so address filters stay
    /// correct (SC-11); this event exposes the actual funding wallet.
    event SubscriptionPaymentFunded(uint256 indexed subscriptionId, address indexed payer, uint256 amount);
    event SubscriptionPastDue(uint256 indexed subscriptionId, address indexed subscriber, address indexed merchant);
    /// @dev A charge of a past-due subscription went through.
    event SubscriptionReactivated(uint256 indexed subscriptionId);
    /// @dev The relayer stopped the merchant from charging, see holdSubscription.
    event SubscriptionHeld(uint256 indexed subscriptionId);
    event SubscriptionCancelled(uint256 indexed subscriptionId);
    event SubscriptionWalletUpdateRequested(uint256 indexed subscriptionId, address indexed oldSubscriber, address indexed newSubscriber);
    event SubscriptionWalletUpdated(uint256 indexed subscriptionId, address indexed oldSubscriber, address indexed newSubscriber);
    event AcceptedTokenUpdated(address indexed token, bool accepted);
    event PlatformFeeUpdated(uint256 oldFee, uint256 newFee);
    event PlatformWalletUpdated(address oldWallet, address newWallet);
    event RelayerUpdated(address indexed oldRelayer, address indexed newRelayer);
    event KeeperUpdated(address indexed oldKeeper, address indexed newKeeper);
    event RelayerCancelLimitUpdated(uint256 oldLimit, uint256 newLimit);
    event GaslessPausedUpdated(bool paused);
    event SubscriptionBackupPayerAdded(uint256 indexed subscriptionId, address indexed backup, uint256 maxAmount);
    event SubscriptionBackupPayerRemoved(uint256 indexed subscriptionId, address indexed backup);
    event TokenRescued(address indexed token, address indexed to, uint256 amount);

    constructor(address _platformWallet, uint256 _platformFee)
        Ownable(msg.sender)
        EIP712("Paylix SubscriptionManager", "1")
    {
        require(_platformFee <= MAX_PLATFORM_FEE_BPS, "Fee too high");
        require(_platformWallet != address(0), "Invalid wallet");
        platformWallet = _platformWallet;
        platformFee = _platformFee;
        emit PlatformWalletUpdated(address(0), _platformWallet);
        emit PlatformFeeUpdated(0, _platformFee);
    }

    /// @notice EIP-712 domain separator — exposed for off-chain signers.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Current BackupPayerConsent nonce for a wallet.
    function getBackupConsentNonce(address backup) external view returns (uint256) {
        return backupConsentNonces[backup];
    }

    /// @notice Current BackupPayerAuth nonce for a subscriber.
    function getBackupAuthNonce(address subscriber) external view returns (uint256) {
        return backupAuthNonces[subscriber];
    }

    /// @dev Reverts for ids that were never issued. Belt-and-braces alongside
    /// `Status.None` (SC-05).
    function _requireExists(uint256 subscriptionId) internal view {
        require(subscriptionId < nextSubscriptionId, "No such subscription");
    }

    struct SubIntentParams {
        address buyer;
        address token;
        address merchant;
        uint256 amount;
        uint256 interval;
        bytes32 productId;
        bytes32 customerId;
        uint256 permitValue;
        uint256 maxFeeBps;
        /// Settlement mechanism this entry point implements. Set by the
        /// contract, never by the relayer.
        uint8 flow;
        uint256 deadline;
    }

    /// @dev Split out of _consumeSubscriptionIntent purely to keep the
    /// 13-field abi.encode off the caller's stack.
    function _hashSubIntent(SubIntentParams memory p, uint256 nonce)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                SUBSCRIPTION_INTENT_TYPEHASH,
                p.buyer,
                p.token,
                p.merchant,
                p.amount,
                p.interval,
                p.productId,
                p.customerId,
                p.permitValue,
                p.maxFeeBps,
                p.flow,
                nonce,
                p.deadline
            )
        );
    }

    /// @dev Verifies the buyer signed exactly these terms and burns the nonce.
    /// Reverts on a bad signature, an expired deadline, or a platform fee above
    /// the ceiling the buyer signed.
    function _consumeSubscriptionIntent(
        SubIntentParams memory p,
        bytes calldata intentSignature
    ) internal {
        _checkSignedTerms(p.deadline, p.maxFeeBps);
        uint256 nonce = _intentNonce(intentSignature);
        _consumeIntent(p.buyer, nonce, _hashSubIntent(p, nonce), intentSignature);
    }

    /// @dev Checked wherever an intent is consumed, so an entry point cannot
    /// forget it (SC-19).
    function _checkSignedTerms(uint256 deadline, uint256 maxFeeBps) internal view {
        require(block.timestamp <= deadline, "Intent expired");
        require(maxFeeBps <= MAX_PLATFORM_FEE_BPS, "maxFeeBps too high");
        require(platformFee <= maxFeeBps, "Fee above signed max");
    }

    function _requireGasless() internal view {
        require(msg.sender == relayer, "Only relayer");
        require(!gaslessPaused, "Gasless paused");
    }

    /// @dev Rules every new subscription meets, however it is created.
    function _checkNewSubscription(SubIntentParams memory p) internal view {
        require(acceptedTokens[p.token], "Token not accepted");
        require(p.amount > 0, "Amount must be > 0");
        require(p.merchant != address(0), "Invalid merchant");
        require(p.buyer != address(0), "Invalid buyer");
        require(p.interval > 0, "Invalid interval");
        require(block.timestamp <= type(uint256).max - p.interval, "Interval too large");
    }

    function _storeSubscription(SubIntentParams memory p) internal returns (uint256 subId) {
        subId = nextSubscriptionId++;
        subscriptions[subId] = Subscription({
            subscriber: p.buyer,
            merchant: p.merchant,
            token: p.token,
            amount: p.amount,
            interval: p.interval,
            nextChargeDate: block.timestamp + p.interval,
            productId: p.productId,
            customerId: p.customerId,
            createdAt: block.timestamp,
            status: Status.Active,
            totalCharged: 0
        });
        subscriptionMaxFeeBps[subId] = p.maxFeeBps;
    }

    /// @dev Submits an EIP-2612 permit. A failure is reported, not raised: the
    /// permit is public, so anyone may have submitted it first, and then the
    /// allowance is already there.
    function _tryPermit(
        address token,
        address owner,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) internal returns (bool) {
        try IERC20Permit(token).permit(owner, address(this), value, deadline, v, r, s) {
            return true;
        } catch {
            return false;
        }
    }

    /// @notice Create a subscription and process the first charge immediately.
    /// @param token    ERC-20 token address (must be in acceptedTokens)
    /// @param merchant Recipient of recurring payments minus platform fee
    /// @param amount   Charge amount per interval in token units
    /// @param interval Seconds between charges
    /// @param productId  Off-chain product identifier
    /// @param customerId Off-chain customer identifier
    /// @return Subscription ID
    function createSubscription(address token, address merchant, uint256 amount, uint256 interval, bytes32 productId, bytes32 customerId) external nonReentrant whenNotPaused returns (uint256) {
        SubIntentParams memory terms = SubIntentParams({
            buyer: msg.sender,
            token: token,
            merchant: merchant,
            amount: amount,
            interval: interval,
            productId: productId,
            customerId: customerId,
            permitValue: 0,
            // Direct creation carries no signature, so there is no signed
            // ceiling and the contract-wide cap applies.
            maxFeeBps: MAX_PLATFORM_FEE_BPS,
            flow: 0,
            deadline: 0
        });
        _checkNewSubscription(terms);
        uint256 subId = _storeSubscription(terms);
        _processPayment(subId);
        _emitSubscriptionCreated(subId, subscriptions[subId]);
        emit SubscriptionTermsSet(subId, 0, 0, false, MAX_PLATFORM_FEE_BPS);
        return subId;
    }

    struct CreateSubPermitParams {
        address token;
        address buyer;
        address merchant;
        uint256 amount;
        uint256 interval;
        bytes32 productId;
        bytes32 customerId;
        uint256 permitValue;
        uint256 maxFeeBps;
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    /// @notice Gasless subscription creation: relayer submits buyer's permit +
    ///         EIP-712 SubscriptionIntent signature. The permit value is typically
    ///         amount * N to cover many billing cycles without re-signing.
    /// @param p Struct with token, buyer, merchant, amount, interval, permit components
    /// @param intentSignature EIP-712 SubscriptionIntent signature from the
    ///        buyer, followed by its nonce (see IntentNonces)
    /// @return Subscription ID
    function createSubscriptionWithPermit(
        CreateSubPermitParams calldata p,
        bytes calldata intentSignature
    ) external nonReentrant whenNotPaused returns (uint256) {
        _requireGasless();
        SubIntentParams memory terms = SubIntentParams({
            buyer: p.buyer,
            token: p.token,
            merchant: p.merchant,
            amount: p.amount,
            interval: p.interval,
            productId: p.productId,
            customerId: p.customerId,
            permitValue: p.permitValue,
            maxFeeBps: p.maxFeeBps,
            flow: FLOW_EIP2612,
            deadline: p.deadline
        });
        _checkNewSubscription(terms);
        require(p.permitValue >= p.amount, "Permit < amount");
        // The buyer signed exactly this merchant, amount, interval, permit
        // value and fee ceiling: a compromised relayer cannot swap any of them.
        _consumeSubscriptionIntent(terms, intentSignature);

        // permitValue is larger than amount on purpose, so later charges have an
        // allowance. A failed permit is fine when the allowance is already
        // there; otherwise the first charge reverts.
        // slither-disable-next-line unused-return
        _tryPermit(p.token, p.buyer, p.permitValue, p.deadline, p.v, p.r, p.s);

        uint256 subId = _storeSubscription(terms);
        _processPayment(subId);
        _emitSubscriptionCreated(subId, subscriptions[subId]);
        emit SubscriptionTermsSet(subId, 0, 0, false, p.maxFeeBps);
        return subId;
    }

    struct CreateSubPermitDiscountParams {
        address token;
        address buyer;
        address merchant;
        uint256 amount;
        uint256 interval;
        bytes32 productId;
        bytes32 customerId;
        uint256 permitValue;
        uint256 discountAmount;
        uint256 discountCycles;
        uint256 maxFeeBps;
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    function _hashDiscountIntent(
        CreateSubPermitDiscountParams calldata p,
        uint256 nonce
    ) internal pure returns (bytes32) {
        // Split across two abi.encode calls to stay under the stack limit.
        // Every field is a value type, so each encodes to exactly one 32-byte
        // word and the concatenation is byte-identical to a single encode.
        return keccak256(
            bytes.concat(
                abi.encode(
                    SUBSCRIPTION_INTENT_DISCOUNT_TYPEHASH,
                    p.buyer,
                    p.token,
                    p.merchant,
                    p.amount,
                    p.interval,
                    p.productId
                ),
                abi.encode(
                    p.customerId,
                    p.permitValue,
                    p.discountAmount,
                    p.discountCycles,
                    p.maxFeeBps,
                    FLOW_EIP2612,
                    nonce,
                    p.deadline
                )
            )
        );
    }

    /// @notice Like createSubscriptionWithPermit but stores a per-subscription
    ///         discount that applies to the first `discountCycles` charges
    ///         (the first of which is the creation charge). The buyer's
    ///         SubscriptionIntentDiscount signature commits to all fields
    ///         including discountAmount and discountCycles, so a compromised
    ///         relayer cannot swap them.
    function createSubscriptionWithPermitDiscount(
        CreateSubPermitDiscountParams calldata p,
        bytes calldata intentSignature
    ) external nonReentrant whenNotPaused returns (uint256) {
        _requireGasless();
        SubIntentParams memory terms = SubIntentParams({
            buyer: p.buyer,
            token: p.token,
            merchant: p.merchant,
            amount: p.amount,
            interval: p.interval,
            productId: p.productId,
            customerId: p.customerId,
            permitValue: p.permitValue,
            maxFeeBps: p.maxFeeBps,
            flow: FLOW_EIP2612,
            deadline: p.deadline
        });
        _checkNewSubscription(terms);
        require(p.permitValue >= p.amount, "Permit < amount");
        require(p.discountAmount < p.amount, "Discount >= amount");
        require(p.discountCycles > 0, "Zero discount cycles");

        _checkSignedTerms(p.deadline, p.maxFeeBps);
        uint256 nonce = _intentNonce(intentSignature);
        _consumeIntent(p.buyer, nonce, _hashDiscountIntent(p, nonce), intentSignature);

        // A failed permit is handled as in createSubscriptionWithPermit.
        // slither-disable-next-line unused-return
        _tryPermit(p.token, p.buyer, p.permitValue, p.deadline, p.v, p.r, p.s);

        uint256 subId = _storeSubscription(terms);
        subscriptionDiscounts[subId] = SubscriptionDiscount({
            discountAmount: p.discountAmount,
            discountCyclesRemaining: p.discountCycles
        });
        _processPayment(subId);
        _emitSubscriptionCreated(subId, subscriptions[subId]);
        emit SubscriptionTermsSet(subId, p.discountAmount, p.discountCycles, false, p.maxFeeBps);
        return subId;
    }

    function _emitSubscriptionCreated(uint256 subId, Subscription storage sub) internal {
        emit SubscriptionCreated(
            subId,
            sub.subscriber,
            sub.merchant,
            sub.token,
            sub.amount,
            sub.interval,
            sub.productId,
            sub.customerId
        );
    }

    /// @dev Packed params for createSubscriptionWithPermit2 — same stack-depth
    /// concern as PaymentVault.Permit2Payment.
    struct CreateSubPermit2Params {
        address token;
        address buyer;
        address merchant;
        uint256 amount;
        uint256 interval;
        bytes32 productId;
        bytes32 customerId;
        uint256 maxFeeBps;
        /// Must equal permit2Permit.sigDeadline so one deadline value gates the
        /// intent as well as the Permit2 signature.
        uint256 deadline;
    }

    /// @notice Create a subscription backed by a Permit2 AllowanceTransfer
    ///         grant. The buyer signs the allowance once; the keeper charges
    ///         via Permit2.transferFrom each cycle.
    /// @param p                 Packed subscription params
    /// @param permit2Permit     Permit2 PermitSingle (spender must be this contract)
    /// @param permit2Signature  Buyer's Permit2 signature
    /// @param intentSignature   EIP-712 SubscriptionIntent signature, followed
    ///                          by its nonce (see IntentNonces)
    function createSubscriptionWithPermit2(
        CreateSubPermit2Params calldata p,
        IPermit2.PermitSingle calldata permit2Permit,
        bytes calldata permit2Signature,
        bytes calldata intentSignature
    ) external nonReentrant whenNotPaused returns (uint256) {
        _requireGasless();
        SubIntentParams memory terms = SubIntentParams({
            buyer: p.buyer,
            token: p.token,
            merchant: p.merchant,
            amount: p.amount,
            interval: p.interval,
            productId: p.productId,
            customerId: p.customerId,
            // The EIP-2612 permit value in the shared typehash; here the Permit2
            // allowance, so the buyer still signs a concrete number.
            permitValue: permit2Permit.details.amount,
            maxFeeBps: p.maxFeeBps,
            flow: FLOW_PERMIT2,
            deadline: p.deadline
        });
        _checkNewSubscription(terms);
        // Permit2 transfer amounts are uint160; refuse anything that would be
        // silently truncated (SC-20).
        require(p.amount <= type(uint160).max, "Amount too large for Permit2");
        require(permit2Permit.spender == address(this), "Permit2 spender mismatch");
        require(permit2Permit.details.token == p.token, "Permit2 token mismatch");
        // Without these the subscription is created and then dies on cycle 2,
        // deep inside Permit2, with no clear cause (SC-09).
        require(permit2Permit.sigDeadline == p.deadline, "Permit2 deadline mismatch");
        require(permit2Permit.details.amount >= p.amount, "Permit2 allowance < amount");
        require(
            uint256(permit2Permit.details.expiration) >= block.timestamp + p.interval,
            "Permit2 expiration too short"
        );
        _consumeSubscriptionIntent(terms, intentSignature);

        // Permit2.permit is public, so anyone can submit the buyer's signature
        // first and use up its nonce. Then the allowance is already stored, and
        // it has to pass the same checks as the permit itself.
        try PERMIT2.permit(p.buyer, permit2Permit, permit2Signature) {} catch {
            // slither-disable-next-line unused-return -- the nonce does not matter here
            (uint160 allowed, uint48 expiration,) =
                PERMIT2.allowance(p.buyer, p.token, address(this));
            require(
                allowed >= p.amount && uint256(expiration) >= block.timestamp + p.interval,
                "Permit2 permit failed"
            );
        }

        uint256 subId = _storeSubscription(terms);
        isPermit2Subscription[subId] = true;
        _processPayment(subId);
        _emitSubscriptionCreated(subId, subscriptions[subId]);
        emit SubscriptionTermsSet(subId, 0, 0, true, p.maxFeeBps);
        return subId;
    }

    /// @dev Effective fee in bps for a subscription: the current platform fee,
    /// clamped to the ceiling the subscriber signed at creation (SC-03).
    function _feeBpsFor(uint256 subscriptionId) internal view returns (uint256) {
        uint256 cap = subscriptionMaxFeeBps[subscriptionId];
        uint256 bps = platformFee;
        return bps <= cap ? bps : cap;
    }

    /// @dev Platform fee owed on `amount`. Rounds down, i.e. in the merchant's
    /// favour, so `fee + merchantAmount == amount` exactly.
    function _feeFor(uint256 subscriptionId, uint256 amount) internal view returns (uint256) {
        if (platformWallet == address(0)) return 0;
        uint256 bps = _feeBpsFor(subscriptionId);
        if (bps == 0) return 0;
        return (amount * bps) / 10000;
    }

    /// @dev Can the Permit2 allowance granted at creation cover `amount` right
    /// now? Read-only, so the keeper path can decide payability *before* it
    /// writes any state — the same shape as the ERC-20 path's `_selectPayer`.
    /// This also removes the old partial-charge hazard: previously the merchant
    /// leg could land and the fee leg fail, leaving state claiming a full
    /// payment with zero fee (SC-07). One allowance check now covers both legs,
    /// so they either both happen or the transaction reverts.
    function _permit2CanPay(uint256 subscriptionId, uint256 amount)
        internal
        view
        returns (bool)
    {
        if (amount == 0 || amount > type(uint160).max) return false;
        Subscription storage sub = subscriptions[subscriptionId];
        // slither-disable-next-line unused-return -- the nonce does not matter here
        (uint160 allowed, uint48 expiration,) =
            PERMIT2.allowance(sub.subscriber, sub.token, address(this));
        if (uint256(expiration) < block.timestamp) return false;
        if (uint256(allowed) < amount) return false;
        // Permit2 itself pulls with the token's own allowance. Revoking that is
        // the usual way to switch Permit2 off.
        IERC20 token = IERC20(sub.token);
        return token.allowance(sub.subscriber, address(PERMIT2)) >= amount
            && token.balanceOf(sub.subscriber) >= amount;
    }

    /// @notice Charge a subscription that is due. Callable by subscriber, merchant,
    ///         relayer or keeper. Once it is past due, only relayer and keeper can
    ///         charge it; a charge that goes through makes it active again.
    ///
    ///         Each charge pays for one interval. Intervals that passed without a
    ///         charge are waived: they can never be collected later.
    ///
    /// @dev Strict checks-effects-interactions: payability is decided with view
    ///      calls only, then every state write happens, then the transfers.
    ///
    ///      Failure handling is therefore split, and callers must handle both:
    ///
    ///      1. **Pre-checkable failures flip the subscription to PastDue and
    ///         return normally** — insufficient balance, insufficient ERC-20 or
    ///         Permit2 allowance, an expired Permit2 allowance, a revoked token
    ///         approval to Permit2, and a charge
    ///         amount that rounds to nothing. `_selectPayer` / `_permit2CanPay`
    ///         detect all of these before any transfer is attempted, so the
    ///         keeper sees a successful transaction and a `SubscriptionPastDue`
    ///         event. The event marks the change: a retry that fails again leaves
    ///         the subscription PastDue and emits nothing.
    ///
    ///      2. **Token-level failures revert the whole transaction.** Once
    ///         payability is established the settlement legs are called without
    ///         a try/catch — that is what makes partial charges impossible, but
    ///         it means anything the views cannot see surfaces as a revert:
    ///         a blacklisted subscriber (USDC on Base implements this), a paused
    ///         or upgraded token, or a token that reverts on transfer for its
    ///         own reasons. The subscription stays `Active` with an unchanged
    ///         `nextChargeDate`, so a naive keeper will retry it forever.
    ///         **The keeper must treat a reverting charge as a dunning signal,
    ///         not a transient error**, and escalate off-chain rather than
    ///         retrying indefinitely. Cancellation still works in this state;
    ///         no funds are at risk.
    ///
    /// @param subscriptionId The subscription to charge
    function chargeSubscription(uint256 subscriptionId) external nonReentrant whenNotPaused {
        _requireExists(subscriptionId);
        Subscription storage sub = subscriptions[subscriptionId];
        bool operator = msg.sender == relayer || msg.sender == keeper;
        require(
            msg.sender == sub.subscriber ||
            msg.sender == sub.merchant ||
            operator,
            "Not authorized to charge"
        );
        bool pastDue = sub.status == Status.PastDue;
        require(sub.status == Status.Active || (pastDue && operator), "Not active");
        require(block.timestamp >= sub.nextChargeDate, "Not due yet");

        // ---- checks ----
        // The discount cycle is previewed, never consumed, until the pull is
        // committed — a failed charge must not burn a discounted cycle (SC-22).
        bool viaPermit2 = isPermit2Subscription[subscriptionId];
        uint256 amount = _previewChargeAmount(subscriptionId);
        uint256 fee = _feeFor(subscriptionId, amount);
        address payer = address(0);
        if (amount > 0 && amount - fee > 0) {
            payer = viaPermit2
                ? (_permit2CanPay(subscriptionId, amount) ? sub.subscriber : address(0))
                : _selectPayer(subscriptionId, IERC20(sub.token), amount);
        }

        if (payer == address(0)) {
            if (!pastDue) {
                sub.status = Status.PastDue;
                emit SubscriptionPastDue(subscriptionId, sub.subscriber, sub.merchant);
            }
            return;
        }

        // ---- effects ----
        uint256 next = sub.nextChargeDate + sub.interval;
        // `<=`: a date equal to now would allow a second charge in this block.
        sub.nextChargeDate = next <= block.timestamp ? block.timestamp + sub.interval : next;
        if (pastDue) {
            sub.status = Status.Active;
            emit SubscriptionReactivated(subscriptionId);
        }
        _bookCharge(subscriptionId, sub, amount, fee);
        if (payer != sub.subscriber) {
            emit SubscriptionPaymentFunded(subscriptionId, payer, amount);
        }

        // ---- interactions ----
        if (viaPermit2) {
            _settleViaPermit2(sub, amount - fee, fee);
        } else {
            _settleViaAllowance(sub, payer, amount - fee, fee);
        }
    }

    /// @dev State and event of one charge. PaymentReceived always reports the
    /// subscription's subscriber in the indexed slot; the funding wallet rides on
    /// SubscriptionPaymentFunded.
    function _bookCharge(
        uint256 subscriptionId,
        Subscription storage sub,
        uint256 amount,
        uint256 fee
    ) internal {
        _consumeDiscountCycle(subscriptionId);
        sub.totalCharged += amount;
        emit PaymentReceived(
            subscriptionId, sub.subscriber, sub.merchant, sub.token, amount, fee, block.timestamp
        );
    }

    function _settleViaPermit2(
        Subscription storage sub,
        uint256 merchantAmount,
        uint256 fee
    ) internal {
        PERMIT2.transferFrom(sub.subscriber, sub.merchant, uint160(merchantAmount), sub.token);
        if (fee > 0) {
            PERMIT2.transferFrom(sub.subscriber, platformWallet, uint160(fee), sub.token);
        }
    }

    function _settleViaAllowance(
        Subscription storage sub,
        address payer,
        uint256 merchantAmount,
        uint256 fee
    ) internal {
        IERC20 token = IERC20(sub.token);
        // slither-disable-next-line arbitrary-send-erc20
        token.safeTransferFrom(payer, sub.merchant, merchantAmount);
        if (fee > 0) {
            // slither-disable-next-line arbitrary-send-erc20
            token.safeTransferFrom(payer, platformWallet, fee);
        }
    }

    /// @notice Cancel a subscription. Callable by subscriber or merchant.
    function cancelSubscription(uint256 subscriptionId) external nonReentrant {
        _requireExists(subscriptionId);
        Subscription storage sub = subscriptions[subscriptionId];
        require(msg.sender == sub.subscriber || msg.sender == sub.merchant, "Not authorized");
        _cancel(subscriptionId);
    }

    /// @notice Gasless cancellation on behalf of a subscriber. Relayer-only,
    ///         at most `relayerCancelLimit` per day.
    function cancelSubscriptionByRelayerForSubscriber(
        uint256 subscriptionId,
        address subscriber
    ) external nonReentrant {
        _countRelayerCancel();
        _requireExists(subscriptionId);
        require(subscriber != address(0), "Invalid subscriber");
        require(subscriptions[subscriptionId].subscriber == subscriber, "Not the subscriber");
        _cancel(subscriptionId);
    }

    /// @notice Gasless cancellation on behalf of a merchant. Relayer-only, at
    ///         most `relayerCancelLimit` per day.
    function cancelSubscriptionByRelayerForMerchant(
        uint256 subscriptionId,
        address merchant
    ) external nonReentrant {
        _countRelayerCancel();
        _requireExists(subscriptionId);
        require(merchant != address(0), "Invalid merchant");
        require(subscriptions[subscriptionId].merchant == merchant, "Not the merchant");
        _cancel(subscriptionId);
    }

    /// @notice Relayer-only: makes an active subscription past due, so that its
    ///         merchant can no longer charge it. For a subscriber who asked to
    ///         cancel while the daily limit is used up; the cancel follows later.
    /// @dev Has no limit because it ends nothing: relayer and keeper can still
    /// charge when a payment is due, and that makes it active again.
    function holdSubscription(uint256 subscriptionId) external nonReentrant {
        require(msg.sender == relayer, "Only relayer");
        Subscription storage sub = subscriptions[subscriptionId];
        require(sub.status == Status.Active, "Not active");
        sub.status = Status.PastDue;
        emit SubscriptionHeld(subscriptionId);
    }

    /// @dev The contract cannot see whether a relayed cancel was asked for, so
    /// the damage of a stolen relayer key is capped instead.
    function _countRelayerCancel() internal {
        require(msg.sender == relayer, "Only relayer");
        require(
            ++relayerCancels[block.timestamp / 1 days] <= relayerCancelLimit,
            "Relayer cancel limit"
        );
    }

    function _isLive(Subscription storage sub) internal view returns (bool) {
        return sub.status == Status.Active || sub.status == Status.PastDue;
    }

    function _cancel(uint256 subscriptionId) internal {
        Subscription storage sub = subscriptions[subscriptionId];
        require(_isLive(sub), "Already inactive");
        sub.status = Status.Cancelled;
        delete pendingWalletUpdates[subscriptionId];
        emit SubscriptionCancelled(subscriptionId);
    }

    /// @notice Request migrating a subscription to a new wallet. The new wallet
    ///         must call acceptSubscriptionWalletUpdate to complete the transfer.
    function requestSubscriptionWalletUpdate(uint256 subscriptionId, address newSubscriber) external nonReentrant {
        _requireExists(subscriptionId);
        Subscription storage sub = subscriptions[subscriptionId];
        require(msg.sender == sub.subscriber, "Not subscriber");
        require(newSubscriber != address(0), "Invalid address");
        require(_isLive(sub), "Not active");

        pendingWalletUpdates[subscriptionId] = newSubscriber;
        emit SubscriptionWalletUpdateRequested(subscriptionId, sub.subscriber, newSubscriber);
    }

    /// @notice Accept a pending wallet migration. Caller becomes the new subscriber.
    function acceptSubscriptionWalletUpdate(uint256 subscriptionId) external nonReentrant {
        require(pendingWalletUpdates[subscriptionId] == msg.sender, "Not pending for caller");

        // Cancelling clears the request, so the subscription is still live here.
        Subscription storage sub = subscriptions[subscriptionId];

        // A Permit2 allowance is keyed on the old owner inside Permit2 and
        // cannot be re-granted from here, so migration would silently guarantee
        // failure one interval later (SC-16).
        require(!isPermit2Subscription[subscriptionId], "Migrate unsupported for Permit2 subs");
        require(
            IERC20(sub.token).allowance(msg.sender, address(this)) >= sub.amount,
            "New wallet has no allowance"
        );

        address oldSubscriber = sub.subscriber;
        sub.subscriber = msg.sender;
        delete pendingWalletUpdates[subscriptionId];

        // Every BackupPayerConsent named the *old* subscriber. Migrating the
        // subscription would silently repoint that consent at a wallet the
        // backup never agreed to back, so the list is cleared and the backups
        // must re-consent under the new owner.
        _clearBackupPayers(subscriptionId);

        emit SubscriptionWalletUpdated(subscriptionId, oldSubscriber, msg.sender);
    }

    /// @notice Add or remove a token from the accepted list.
    function setAcceptedToken(address token, bool accepted) external onlyOwner {
        acceptedTokens[token] = accepted;
        emit AcceptedTokenUpdated(token, accepted);
    }

    /// @notice Update the platform fee. Max 1000 bps (10%). Live subscriptions
    ///         clamp to the ceiling their subscriber signed, so a raise only
    ///         affects subscriptions that signed for at least this much.
    function setPlatformFee(uint256 _fee) external onlyOwner {
        require(_fee <= MAX_PLATFORM_FEE_BPS, "Fee too high");
        uint256 old = platformFee;
        platformFee = _fee;
        emit PlatformFeeUpdated(old, _fee);
    }

    /// @notice Update the wallet that receives platform fees.
    function setPlatformWallet(address _wallet) external onlyOwner {
        require(_wallet != address(0), "Invalid wallet");
        address old = platformWallet;
        platformWallet = _wallet;
        emit PlatformWalletUpdated(old, _wallet);
    }

    /// @notice Set the authorized relayer address for gasless operations.
    function setRelayer(address _relayer) external onlyOwner {
        require(_relayer != address(0), "Invalid relayer address");
        address old = relayer;
        relayer = _relayer;
        emit RelayerUpdated(old, _relayer);
    }

    /// @notice Set the address that may charge due subscriptions.
    function setKeeper(address _keeper) external onlyOwner {
        require(_keeper != address(0), "Invalid keeper address");
        address old = keeper;
        keeper = _keeper;
        emit KeeperUpdated(old, _keeper);
    }

    /// @notice Set how many subscriptions the relayer may cancel per UTC day.
    function setRelayerCancelLimit(uint256 limit) external onlyOwner {
        uint256 old = relayerCancelLimit;
        relayerCancelLimit = limit;
        emit RelayerCancelLimitUpdated(old, limit);
    }

    /// @notice Toggle gasless paths without pausing the entire contract.
    function setGaslessPaused(bool _paused) external onlyOwner {
        gaslessPaused = _paused;
        emit GaslessPausedUpdated(_paused);
    }

    /// @notice Sweep tokens sent here directly. The manager holds no user
    ///         balances between transactions.
    function rescueToken(address token, address to, uint256 amount) external onlyOwner {
        require(to != address(0), "Invalid recipient");
        emit TokenRescued(token, to, amount);
        IERC20(token).safeTransfer(to, amount);
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    /// @notice Disabled — see PaymentVault.renounceOwnership (SC-14).
    function renounceOwnership() public pure override {
        revert("Renounce disabled");
    }

    // Charges read sub.subscriber and sub.merchant from storage. Those fields are
    // written at creation (and the subscriber again when a new wallet accepts a
    // migration):
    //   - createSubscription: subscriber = msg.sender (the buyer signs the tx)
    //   - createSubscriptionWithPermit: subscriber/merchant come from a buyer-
    //     signed EIP-712 SubscriptionIntent verified in _consumeSubscriptionIntent
    // So although slither's arbitrary-send-erc20 detector flags `from = sub.subscriber`
    // as untrusted, the buyer has provably consented to this exact merchant +
    // amount + interval at creation time. See test_reverts_if_relayer_swaps_*
    // in test/SubscriptionManagerPermit.t.sol.

    /// @dev Effective charge amount for this cycle without mutating discount
    ///      state. Callers that commit to a pull follow up with
    ///      _consumeDiscountCycle.
    function _previewChargeAmount(uint256 subscriptionId) internal view returns (uint256) {
        Subscription storage sub = subscriptions[subscriptionId];
        SubscriptionDiscount storage d = subscriptionDiscounts[subscriptionId];
        if (d.discountCyclesRemaining == 0 || d.discountAmount == 0) {
            return sub.amount;
        }
        if (d.discountAmount >= sub.amount) return 0;
        return sub.amount - d.discountAmount;
    }

    /// @dev Burns one discounted cycle. No-op when no discount is active.
    function _consumeDiscountCycle(uint256 subscriptionId) internal {
        SubscriptionDiscount storage d = subscriptionDiscounts[subscriptionId];
        if (d.discountCyclesRemaining == 0 || d.discountAmount == 0) return;
        uint256 remaining = d.discountCyclesRemaining - 1;
        d.discountCyclesRemaining = remaining;
        emit SubscriptionDiscountConsumed(subscriptionId, remaining);
    }

    /// @dev The creation charge. Reverts when it cannot be paid, which unwinds
    /// the whole creation.
    function _processPayment(uint256 subscriptionId) internal {
        Subscription storage sub = subscriptions[subscriptionId];
        uint256 amount = _previewChargeAmount(subscriptionId);
        uint256 fee = _feeFor(subscriptionId, amount);
        require(amount - fee > 0, "Amount too small for fee");

        _bookCharge(subscriptionId, sub, amount, fee);
        if (isPermit2Subscription[subscriptionId]) {
            _settleViaPermit2(sub, amount - fee, fee);
        } else {
            _settleViaAllowance(sub, sub.subscriber, amount - fee, fee);
        }
    }

    /// @dev Picks the funding wallet for this cycle: the primary subscriber if
    /// it can cover, else the first consented backup that can. Returns
    /// address(0) when nobody can pay.
    function _selectPayer(uint256 subscriptionId, IERC20 token, uint256 amount)
        internal
        view
        returns (address)
    {
        address primary = subscriptions[subscriptionId].subscriber;
        if (
            token.allowance(primary, address(this)) >= amount &&
            token.balanceOf(primary) >= amount
        ) {
            return primary;
        }

        address[] storage backups = subscriptionBackups[subscriptionId];
        uint256 n = backups.length;
        for (uint256 i = 0; i < n; i++) {
            address b = backups[i];
            // backupPayerMaxAmount is written only from a BackupPayerConsent
            // signature by `b` itself, and caps what this subscription may pull
            // from that wallet per cycle. A wallet may consent to less than the
            // full charge — it is then simply skipped, rather than the whole
            // authorization being refused up front.
            if (
                backupPayerMaxAmount[subscriptionId][b] >= amount &&
                token.allowance(b, address(this)) >= amount &&
                token.balanceOf(b) >= amount
            ) {
                return b;
            }
        }
        return address(0);
    }

    // -------------------------------------------------------------------
    // Backup payers (wallet-walk). Both sides must sign: the primary
    // subscriber authorizes the wallet via BackupPayerAuth, and the backup
    // wallet consents via BackupPayerConsent, which binds the subscription
    // id, the primary, the token and a per-charge cap. When the primary
    // runs out of funds, chargeSubscription walks this list and pulls from
    // the first backup that consented to at least this cycle's amount.
    // -------------------------------------------------------------------

    /// @notice View list of backup payer addresses for a subscription.
    function getSubscriptionBackups(uint256 subscriptionId)
        external
        view
        returns (address[] memory)
    {
        return subscriptionBackups[subscriptionId];
    }

    struct BackupPayerParams {
        uint256 subscriptionId;
        address backup;
        uint256 authDeadline;
        uint256 maxAmount;
        uint256 consentDeadline;
        uint256 permitValue;
        uint256 permitDeadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    function _verifyBackupAuth(
        uint256 subscriptionId,
        address backup,
        address subscriber,
        uint256 authDeadline,
        bytes calldata subscriberAuthSig
    ) internal {
        uint256 nonce = backupAuthNonces[subscriber];
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    BACKUP_PAYER_AUTH_TYPEHASH,
                    subscriptionId,
                    backup,
                    nonce,
                    authDeadline
                )
            )
        );
        require(ECDSA.recover(digest, subscriberAuthSig) == subscriber, "Bad subscriber auth");
        unchecked { backupAuthNonces[subscriber] = nonce + 1; }
    }

    /// @dev Verifies the backup wallet's own EIP-712 consent. This is what makes
    /// the wallet-walk safe: an ERC-20 allowance grants spending power, it does
    /// not express agreement to bankroll a specific subscription (SC-01).
    function _verifyBackupConsent(
        BackupPayerParams calldata p,
        address subscriber,
        address token,
        bytes calldata backupConsentSig
    ) internal {
        uint256 nonce = backupConsentNonces[p.backup];
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    BACKUP_PAYER_CONSENT_TYPEHASH,
                    p.subscriptionId,
                    subscriber,
                    token,
                    p.maxAmount,
                    nonce,
                    p.consentDeadline
                )
            )
        );
        require(ECDSA.recover(digest, backupConsentSig) == p.backup, "Bad backup consent");
        unchecked { backupConsentNonces[p.backup] = nonce + 1; }
    }

    /// @notice Add a backup payer. Relayer-submitted, gasless for both
    ///         the primary subscriber and the backup wallet. The primary
    ///         signs a BackupPayerAuth EIP-712 message; the backup signs a
    ///         BackupPayerConsent EIP-712 message *and* an EIP-2612 permit
    ///         granting the contract allowance on their token.
    function addSubscriptionBackupPayer(
        BackupPayerParams calldata p,
        bytes calldata subscriberAuthSig,
        bytes calldata backupConsentSig
    ) external nonReentrant whenNotPaused {
        _requireGasless();
        require(block.timestamp <= p.authDeadline, "Auth expired");
        require(block.timestamp <= p.consentDeadline, "Consent expired");
        _requireExists(p.subscriptionId);

        Subscription storage sub = subscriptions[p.subscriptionId];
        // A past-due subscription can recover, and a backup payer is one way to.
        require(_isLive(sub), "Not active");
        // Permit2 charges only ever pull from the subscriber.
        require(!isPermit2Subscription[p.subscriptionId], "Backup unsupported for Permit2 subs");
        require(
            p.backup != address(0) && p.backup != sub.subscriber,
            "Invalid backup"
        );
        // A backup names its own per-charge ceiling. It may be below
        // `sub.amount` — that wallet is then skipped at charge time instead of
        // funding a cycle it never agreed to cover.
        require(p.maxAmount > 0, "Zero backup cap");
        require(p.permitValue >= p.maxAmount, "Permit < backup cap");

        address[] storage backups = subscriptionBackups[p.subscriptionId];
        require(backups.length < MAX_BACKUP_PAYERS, "Too many backups");
        for (uint256 i = 0; i < backups.length; i++) {
            require(backups[i] != p.backup, "Already added");
        }

        _verifyBackupAuth(
            p.subscriptionId,
            p.backup,
            sub.subscriber,
            p.authDeadline,
            subscriberAuthSig
        );
        _verifyBackupConsent(p, sub.subscriber, sub.token, backupConsentSig);

        // Effects before interactions: the permit call below is the only
        // external call, and a failure reverts the whole transaction.
        backups.push(p.backup);
        backupPayerMaxAmount[p.subscriptionId][p.backup] = p.maxAmount;
        emit SubscriptionBackupPayerAdded(p.subscriptionId, p.backup, p.maxAmount);

        // Submit the backup's permit. A failure is only tolerable if the wallet
        // already has standing allowance — swallowing it unconditionally is what
        // let garbage permit components through (SC-01).
        if (!_tryPermit(sub.token, p.backup, p.permitValue, p.permitDeadline, p.v, p.r, p.s)) {
            require(
                IERC20(sub.token).allowance(p.backup, address(this)) >= p.permitValue,
                "Backup permit failed"
            );
        }
    }

    /// @dev Drops every backup payer and its cap, emitting one removal event
    /// each so the indexer can follow.
    function _clearBackupPayers(uint256 subscriptionId) internal {
        address[] storage backups = subscriptionBackups[subscriptionId];
        uint256 n = backups.length;
        for (uint256 i = 0; i < n; i++) {
            address b = backups[i];
            delete backupPayerMaxAmount[subscriptionId][b];
            emit SubscriptionBackupPayerRemoved(subscriptionId, b);
        }
        delete subscriptionBackups[subscriptionId];
    }

    /// @notice Remove a backup payer. Callable by the primary subscriber or by
    ///         the backup wallet itself — the party whose funds are at risk must
    ///         always be able to walk away unilaterally (SC-02).
    function removeSubscriptionBackupPayer(uint256 subscriptionId, address backup)
        external
        nonReentrant
    {
        Subscription storage sub = subscriptions[subscriptionId];
        require(
            msg.sender == sub.subscriber || msg.sender == backup,
            "Not subscriber or backup"
        );

        address[] storage backups = subscriptionBackups[subscriptionId];
        uint256 n = backups.length;
        for (uint256 i = 0; i < n; i++) {
            if (backups[i] == backup) {
                if (i != n - 1) backups[i] = backups[n - 1];
                backups.pop();
                delete backupPayerMaxAmount[subscriptionId][backup];
                emit SubscriptionBackupPayerRemoved(subscriptionId, backup);
                return;
            }
        }
        revert("Backup not found");
    }
}
