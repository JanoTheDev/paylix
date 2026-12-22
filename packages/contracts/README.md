# @paylix/contracts

Solidity contracts for the Paylix payment protocol. Non-custodial USDC settlement on Base.

## Contracts

### PaymentVault

One-time payment settlement. Buyers pay merchants directly in USDC with an optional platform fee split in the same transaction.

- **Direct flow** — buyer calls `createPayment` and USDC transfers directly to the merchant
- **Gasless flow** — relayer calls `createPaymentWithPermit` using the buyer's EIP-2612 permit + EIP-712 PaymentIntent signature. The buyer never needs ETH.
- Platform fee is capped at 10% (1000 bps) and deducted atomically. The fee ceiling the buyer agreed to (`maxFeeBps`) is part of the signed intent — raising `platformFee` voids outstanding signatures instead of repricing them. **The direct `createPayment` path has no signed intent and therefore no ceiling**: the fee is read from storage at settlement, so the owner can front-run a direct payment with a fee raise (bounded by 1000 bps). Direct callers should check `platformFee()`, or use the gasless path.
- Every signed intent also binds a `flow` identifier (`FLOW_EIP2612` / `FLOW_PERMIT2` / `FLOW_DAI_PERMIT`), so an intent signed for one settlement mechanism cannot be replayed through another against a residual allowance.
- `Ownable2Step`, `ReentrancyGuard`, `Pausable`. `renounceOwnership` is disabled.
- `rescueToken` (owner-only) sweeps stray tokens; the vault holds no user balance between transactions.

### SubscriptionManager

Recurring USDC billing with keeper-driven charges.

- **Direct flow** — buyer calls `createSubscription`, first charge is processed immediately
- **Gasless flow** — relayer calls `createSubscriptionWithPermit` with buyer's permit (sized for many cycles) + EIP-712 SubscriptionIntent signature
- `chargeSubscription` may be called by the subscriber, the merchant, the relayer or the keeper once `nextChargeDate` is reached
- **Every charge pays for one interval, and intervals nobody charged are waived.** The next date is the old date plus one interval; when that is not in the future, it is now plus one interval. A merchant can therefore never collect missed periods back to back. A charge made shortly before the next date is still followed by the next charge on its normal date.
- Charge failures split two ways. **Pre-checkable** ones — no balance, no/expired allowance — are detected by view calls before any transfer, so `chargeSubscription` flips the subscription to `PastDue` and returns normally. **Token-level** ones the views cannot see — a blacklisted subscriber (USDC on Base implements blacklisting), a paused token — revert the whole transaction, leaving the subscription `Active` with an unchanged `nextChargeDate`. That is the price of making partial charges impossible; **the keeper must escalate a reverting charge to dunning rather than retrying it forever**. No funds are at risk in either case, and cancellation works in both.
- **`PastDue` recovers.** The relayer or the keeper can charge again; a charge that goes through emits `SubscriptionReactivated` followed by `PaymentReceived`, takes one payment and makes the subscription `Active`. A retry that fails again changes nothing and emits nothing. The subscriber and the merchant cannot charge a past-due subscription. How often to retry, and when to give up and cancel, is decided off-chain.
- Subscribers can request wallet updates (two-step: request → accept by new wallet). The new wallet must already hold an allowance, and Permit2-backed subscriptions can neither be migrated nor have backup payers. Both work while the subscription is past due.
- Relayer-scoped cancel helpers for gasless cancellation on behalf of subscribers or merchants, at most `relayerCancelLimit` per UTC day (100 after deployment, `setRelayerCancelLimit` changes it, 0 stops them). The contract cannot see whether a relayed cancel was asked for, so the limit is what bounds a stolen relayer key. Subscribers and merchants can always cancel themselves. `gaslessPaused` does not stop cancels. When the limit is used up, the relayer can call `holdSubscription`: the subscription becomes `PastDue`, so the merchant cannot charge somebody who asked to leave, and the cancel follows the next day. A hold ends nothing; the next charge by relayer or keeper undoes it.
- Per-subscription fee ceiling: the `maxFeeBps` the subscriber signed is stored at creation and clamps `platformFee` on every future charge.
- **Backup payers** — a subscription can list up to `MAX_BACKUP_PAYERS` fallback wallets. Adding one needs *two* signatures: the primary's `BackupPayerAuth` and the backup wallet's own `BackupPayerConsent` (binding subscription id + subscriber + token + a per-charge `maxAmount` + nonce + deadline). A backup can remove itself at any time, and migrating the subscription to a new wallet clears the whole backup list — consent named the *old* subscriber.

  > **`maxAmount` is a cap per charge, not in total.** A backup wallet can pay every cycle for as long as the subscription runs, normally once per interval. A charge made just before the next date is followed by the next one on that date, so two can come close together. Size the ERC-20 allowance you grant accordingly, and prefer a `maxAmount` close to the subscription amount.
- `Status.None` is the enum zero value, so an id that was never issued can never read back as active.

### MockUSDC

ERC-20 + ERC-2612 permit token for testnet. 6 decimals, owner-only minting.

## Roles

| Role | Can | Cannot |
|------|-----|--------|
| Owner (multisig) | Set the fee (max 10%), fee wallet, accepted tokens, relayer, keeper and cancel limit; pause; sweep stray tokens | Take money from a buyer, or raise the fee of a running subscription above what its subscriber signed |
| Relayer | Submit intents buyers signed, add backup payers both sides signed, charge due subscriptions, cancel up to the daily limit, hold a subscription | Change any signed term |
| Keeper | Charge due and past-due subscriptions | Anything else |

Relayer and keeper may be the same address, but two keys are better: the process that renews subscriptions then does not hold the key that can cancel them.

## Signed intents and nonces

Buyers sign EIP-712 intents. Domain: name `Paylix PaymentVault` or `Paylix SubscriptionManager`, version `1`. `version()` is something else: the version of the contract interface, now `"2"`.

Intent nonces are **unordered**: any `uint256` the buyer has not used on that contract. Two checkouts, or a trial that converts in two weeks and a purchase in between, no longer void each other. Take a random 256-bit number, or call `getIntentNonce(buyer)`, which returns a fresh value per block. Two intents signed from it within one block carry the same nonce, and only one of them can settle: use random numbers when signing several. `intentNonceUsed(buyer, nonce)` tells whether an intent was settled.

The nonce is sent at the end of the `intentSignature` argument, which is always 97 bytes:

```
intentSignature = r (32) || s (32) || v (1) || nonce (32)
```

`BackupPayerAuth` and `BackupPayerConsent` are plain 65-byte signatures with a counter each: `getBackupAuthNonce(subscriber)` and `getBackupConsentNonce(backup)`.

The token's own EIP-2612 permit still has a counter that the contracts cannot change. For a trial, submit the permit directly on the token when the trial starts: the contract accepts an already used permit if the allowance is there.

## Security Model

- **Non-custodial**: contracts never hold user balances. USDC moves directly from buyer to merchant via `safeTransferFrom`. The one exception is `createPaymentWithPermit2`, which takes custody for the duration of a single transaction and asserts the received balance delta equals the requested amount (fee-on-transfer tokens are rejected).
- **Intent binding**: gasless paths require an EIP-712 signed intent from the buyer, binding the exact merchant, amount, token, fee ceiling, and nonce. A compromised relayer cannot redirect funds or settle at a worse fee than was signed.
- **Consent, not allowance**: an ERC-20 allowance is never treated as agreement to fund a specific subscription. Backup payers must sign `BackupPayerConsent` themselves.
- **Permit front-run safety**: permit calls are wrapped in `try/catch` so an already-consumed permit doesn't revert the entire transaction if allowance is sufficient. On the backup-payer path the failure is *not* swallowed: if the permit reverts, the wallet must already carry at least `permitValue` of allowance or the whole call reverts.
- **Access control**: admin functions use `Ownable2Step` (two-step ownership transfer). Emergency `pause`/`unpause` is owner-only. `renounceOwnership` reverts on both contracts — renouncing would permanently brick relayer rotation and the pause switch.
- **Accepted tokens**: accept only plain ERC-20 tokens. Fee-on-transfer and rebasing tokens would pay the merchant less than was signed; only the one-time Permit2 path detects them. Removing a token stops new payments and subscriptions, not the charges of running subscriptions.
- **Known residual approval**: `createPaymentWithDaiPermit` uses DAI's legacy `allowed = true` permit, which grants the vault an *unlimited standing allowance* on the buyer's DAI. Nothing in the vault can move it without a fresh buyer intent signature, but it survives the checkout; buyers who want it gone must revoke on the token.

## Development

Contracts are built and tested with [Foundry](https://book.getfoundry.sh/).

```shell
forge build
forge test
forge test --fuzz-runs 1000    # CI fuzz level
forge fmt
```

On Windows (via WSL):

```shell
wsl bash -lc "cd /mnt/c/path/to/paylix/packages/contracts && ~/.foundry/bin/forge test"
```

### Test Suite

| File | Coverage |
|------|----------|
| `PaymentVault.t.sol` | Core payment flows, fee math, access control |
| `PaymentVaultPause.t.sol` | Pause/unpause behavior |
| `PaymentVaultPermit.t.sol` | Gasless permit + intent verification, relayer restrictions |
| `PaymentVaultPermit2.t.sol` | Permit2 settlement path, against the real Permit2 code |
| `PaymentVaultDaiPermit.t.sol` | DAI legacy-permit settlement path |
| `SubscriptionManager.t.sol` | Subscription lifecycle, charging, cancellation, wallet updates |
| `SubscriptionManagerPause.t.sol` | Pause/unpause behavior |
| `SubscriptionManagerPermit.t.sol` | Gasless subscription creation, intent binding |
| `SubscriptionManagerPermit2.t.sol` | Permit2 recurring-charge path, against the real Permit2 code |
| `SubscriptionManagerDiscount.t.sol` | On-chain coupon shapes |
| `SubscriptionManagerBackup.t.sol` | Wallet-walk, two-sided backup consent, self-removal |
| `SubscriptionManagerPhantom.t.sol` | Nonexistent subscription ids, migration preconditions |
| `SubscriptionManagerRecovery.t.sol` | Keeper role, past-due recovery, waived periods, relayer cancel limit |
| `PlatformFeeBinding.t.sol` | Signed fee ceilings vs. mid-lifecycle `setPlatformFee` |
| `Ownership.t.sol` | `Ownable2Step` handoff, disabled renounce, onlyOwner revert paths |
| `Reentrancy.t.sol` | Malicious-token reentrancy against both contracts |
| `FeeMath.t.sol` | Fuzzed fee split; invariants: no custody, value conservation, never above the signed amount or fee, never twice in a period, cancelled stays cancelled; and a deterministic reachability test proving the invariant handler visits PastDue, wallet-walk, discount and Permit2 states |
| `HostileTokens.t.sol` | Fee-on-transfer token rejection, residual-balance safety, rescue |
| `Deploy.t.sol` | Both deploy scripts set relayer, keeper, tokens and owner |
| `MockUSDC.t.sol` | Token minting, decimals |
| `mainnet-fork/PaymentVaultMainnetFork.t.sol` | Fork tests against real USDC on Base |

### Static Analysis

Slither runs in CI with `fail-on: medium`. Config is in `slither.config.json`. Low and informational detectors are **enabled** (they surface in the SARIF upload and PR annotations without blocking the build); only optimization detectors are excluded.

There are no open findings of medium or higher. False positives are silenced on the line itself, with the reason. What remains is low or informational and accepted: time comparisons (billing dates are days apart), the loop over at most five backup payers, state written after a permit (every entry point is `nonReentrant`), and naming.

Contract size limit is 24,576 bytes: `forge build --sizes` shows what is left. The new signature handling has not had an external review; get one before a mainnet deployment.

### Deployment

```shell
# Testnet (Base Sepolia) — MULTISIG_OWNER optional
forge script script/DeployTestnet.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast

# Mainnet — MULTISIG_OWNER required
forge script script/DeployMainnet.s.sol --rpc-url $BASE_RPC_URL --broadcast
```

`DeployMainnet` requires `DEPLOYER_PRIVATE_KEY`, `PLATFORM_WALLET`, `RELAYER_ADDRESS`, `KEEPER_ADDRESS`, `USDC_ADDRESS` and `MULTISIG_OWNER`. `DeployTestnet` needs the same without the last two. `ACCEPTED_TOKENS` is optional in both: a comma-separated list of further tokens to accept, for example USDT. The script asserts that every token is a contract before deploying, and after deploying asserts the accepted token, relayer, keeper, platform wallet, fee, and that `transferOwnership(MULTISIG_OWNER)` is pending.

**The deploy is not finished until the multisig calls `acceptOwnership()` on both contracts** — `Ownable2Step` keeps the deployer EOA as owner until it does.

### Replacing contracts that are in use

The contracts are not upgradeable. A new deployment starts empty, and subscriptions **cannot be moved**: each one lives, with its allowance and its signed fee ceiling, in the `SubscriptionManager` that created it. The old one therefore keeps charging until its last subscription has ended. In this order:

1. Contracts of version 1 have no keeper role: only their relayer can renew. As long as one of them has subscribers, the key of its relayer has to be both relayer and keeper, so deploy the new contracts with that wallet's address for both.
2. Deploy both contracts, let the multisig call `acceptOwnership()` on both, and check on the chain (the checks in the script run before anything is sent) `owner()` (the multisig), `pendingOwner()` (zero), `version()`, `relayer()`, `keeper()`, `acceptedTokens(...)`, `platformFee()` and `platformWallet()`.
3. Let open checkouts expire. An intent is signed for one contract address, so one signed for the old contract cannot be settled on the new one. A trial that has not converted yet was signed for the old contract too: wait for its conversion, or ask the buyer to sign again.
4. In the configuration of the web app and the indexer, set `<NETWORK>_PAYMENT_VAULT` and `<NETWORK>_SUBSCRIPTION_MANAGER` to the new addresses and add the old manager to `<NETWORK>_RETIRED_SUBSCRIPTION_MANAGERS` (comma-separated). Without that last line nobody renews the existing subscriptions. Restart both.
5. When no trial or checkout for the old contracts is open any more, call `setGaslessPaused(true)` on the old manager and `pause()` on the old vault. **Do not `pause()` the old manager**: that stops the charges too.
6. In contracts of version 1 a failed payment is final (`PastDue` cannot recover) and missed periods can be collected afterwards, by the merchant as well. Those subscribers need a new subscription on the new contract after a failed payment.
7. When the old manager has no active subscription left, remove it from the list and `pause()` it. Buyers who want to can then revoke their allowance to it.

### Storage

For operators who read state directly. The first slots are inherited: owner (0), pending owner (1), reentrancy status (2), paused (3), EIP-712 fallbacks (4, 5). `forge inspect <contract> storage-layout` prints the full table.

| Slot | PaymentVault | SubscriptionManager |
|------|--------------|---------------------|
| 6 | `intentNonceUsed` | `intentNonceUsed` |
| 7 | `platformWallet` | `platformWallet` |
| 8 | `platformFee` | `platformFee` |
| 9 | `acceptedTokens` | `acceptedTokens` |
| 10 | `relayer`, `gaslessPaused` | `nextSubscriptionId` |
| 11 | | `subscriptions` |
| 12 | | `pendingWalletUpdates` |
| 13 | | `relayer`, `gaslessPaused` |
| 14 | | `keeper` |
| 15 | | `relayerCancelLimit` |
| 16 | | `relayerCancels` (by UTC day) |
| 17 | | `subscriptionDiscounts` |
| 18 | | `subscriptionBackups` |
| 19 | | `isPermit2Subscription` |
| 20 | | `subscriptionMaxFeeBps` |
| 21 | | `backupPayerMaxAmount` |
| 22 | | `backupConsentNonces` |
| 23 | | `backupAuthNonces` |

### Events

Both contracts: `PaymentReceived` (different fields per contract), `AcceptedTokenUpdated`, `PlatformFeeUpdated`, `PlatformWalletUpdated`, `RelayerUpdated`, `GaslessPausedUpdated`, `TokenRescued`, and OpenZeppelin's `Paused`, `Unpaused`, `OwnershipTransferStarted`, `OwnershipTransferred`.

| SubscriptionManager | When |
|------|------|
| `SubscriptionCreated`, `SubscriptionTermsSet` | Creation, after the `PaymentReceived` of the first charge |
| `PaymentReceived` | Every charge; `subscriber` is the subscriber, also when a backup paid |
| `SubscriptionPaymentFunded` | A backup wallet paid; names it |
| `SubscriptionDiscountConsumed` | A discounted charge |
| `SubscriptionPastDue` | A charge could not be paid. Only on the change from active |
| `SubscriptionReactivated` | A past-due subscription was charged. Comes before `PaymentReceived` |
| `SubscriptionHeld` | The relayer made it past due after a cancel request over the daily limit |
| `SubscriptionCancelled` | Cancelled by anyone |
| `SubscriptionWalletUpdateRequested`, `SubscriptionWalletUpdated` | Wallet migration |
| `SubscriptionBackupPayerAdded`, `SubscriptionBackupPayerRemoved` | Backup payers |
| `KeeperUpdated`, `RelayerCancelLimitUpdated` | Owner changes |

New in version 2: `SubscriptionReactivated`, `SubscriptionHeld`, `KeeperUpdated`, `RelayerCancelLimitUpdated`. All others are unchanged.

### ABIs

`abi/*.json` is generated from `src/` and published via the package `exports` map. Regenerate after any contract change:

```shell
./export-abi.sh
```

`script/check-abi-drift.sh` regenerates them and fails if they differ from what is committed. CI runs it.

## License

[AGPL-3.0](../../LICENSE)
