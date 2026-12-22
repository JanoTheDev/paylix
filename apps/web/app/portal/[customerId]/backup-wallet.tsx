"use client";

import { useAppKit } from "@reown/appkit/react";
import { useState } from "react";
import type { Address } from "viem";
import { useAccount, useSignTypedData, useSwitchChain } from "wagmi";
import { describeWalletError } from "@/app/checkout/[sessionId]/wallet-errors";
import type { CheckoutNetwork } from "@/app/checkout/[sessionId]/types";
import { Web3Providers } from "@/components/providers";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { truncateAddress } from "@/lib/format";
import {
  backupPayerAuth,
  backupPayerConsent,
  eip2612Permit,
  splitSignature,
} from "@/lib/typed-data";
import { PortalError, portalFetch } from "./portal-api";

/** Both wallets are often on different phones, so there is time to switch. */
const VALID_SECONDS = 45 * 60;

interface Terms {
  now: number;
  chainId: number;
  contract: Address;
  onChainId: string;
  subscriber: Address;
  amount: string;
  token: { address: Address; name: string; version: string };
  authNonce: string;
  backup: { consentNonce: string; permitNonce: string; permitValue: string } | null;
}
/** What the subscriber signed, kept while the other wallet is connected. */
interface Allowed {
  backup: Address;
  subscriberAuthSig: string;
  authDeadline: number;
}

interface BackupWalletProps {
  subscriptionId: string;
  customerId: string;
  price: string;
  onClose: () => void;
  onAdded: () => void;
}

export default function BackupWallet(props: BackupWalletProps) {
  return (
    <Web3Providers>
      <BackupWalletDialog {...props} />
    </Web3Providers>
  );
}

/** Nothing here costs a fee, so only the name of the network is ever shown. */
const WORDS = { name: "the network of this subscription", gasSymbol: "coin" } as CheckoutNetwork;

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

function BackupWalletDialog({
  subscriptionId,
  customerId,
  price,
  onClose,
  onAdded,
}: BackupWalletProps) {
  const { open } = useAppKit();
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const [wallet, setWallet] = useState("");
  const [allowed, setAllowed] = useState<Allowed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = `subscriptions/${subscriptionId}/backup-payer`;

  async function load(backup: Address): Promise<Terms> {
    const query = new URLSearchParams({ customerId, backup });
    const terms = await portalFetch<Terms>(`${path}?${query}`);
    if (chainId !== terms.chainId) {
      setBusy("Switch the network in your wallet…");
      await switchChainAsync({ chainId: terms.chainId });
    }
    return terms;
  }

  async function step(work: () => Promise<void>) {
    if (busy) return;
    setBusy("Checking…");
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof PortalError ? err.message : describeWalletError(err, WORDS));
    } finally {
      setBusy(null);
    }
  }

  const allow = () =>
    step(async () => {
      const backup = wallet.trim() as Address;
      const terms = await load(backup);
      if (same(backup, terms.subscriber)) {
        throw new PortalError("This wallet pays already. Enter another one.");
      }
      if (!same(address, terms.subscriber)) {
        throw new PortalError(
          `Connect the wallet that pays now, ${truncateAddress(terms.subscriber)}. ${truncateAddress(address ?? "")} is connected.`,
        );
      }
      setBusy("Confirm in your wallet…");
      const deadline = terms.now + VALID_SECONDS;
      const subscriberAuthSig = await signTypedDataAsync(
        backupPayerAuth({
          chainId: terms.chainId,
          contract: terms.contract,
          subscriptionId: BigInt(terms.onChainId),
          backup,
          nonce: BigInt(terms.authNonce),
          deadline: BigInt(deadline),
        }),
      );
      setAllowed({ backup, subscriberAuthSig, authDeadline: deadline });
    });

  const agree = () =>
    step(async () => {
      if (!allowed) return;
      const terms = await load(allowed.backup);
      if (!same(address, allowed.backup) || !terms.backup) {
        throw new PortalError(
          `Connect the backup wallet, ${truncateAddress(allowed.backup)}. ${truncateAddress(address ?? "")} is connected.`,
        );
      }
      const deadline = terms.now + VALID_SECONDS;
      const permitValue = BigInt(terms.backup.permitValue);
      setBusy("Signature 1 of 2: agree to pay…");
      const backupConsentSig = await signTypedDataAsync(
        backupPayerConsent({
          chainId: terms.chainId,
          contract: terms.contract,
          subscriptionId: BigInt(terms.onChainId),
          subscriber: terms.subscriber,
          token: terms.token.address,
          maxAmount: BigInt(terms.amount),
          nonce: BigInt(terms.backup.consentNonce),
          deadline: BigInt(deadline),
        }),
      );
      setBusy("Signature 2 of 2: allow the payments…");
      const permit = await signTypedDataAsync(
        eip2612Permit({
          chainId: terms.chainId,
          token: terms.token.address,
          tokenName: terms.token.name,
          tokenVersion: terms.token.version,
          owner: allowed.backup,
          spender: terms.contract,
          value: permitValue,
          nonce: BigInt(terms.backup.permitNonce),
          deadline: BigInt(deadline),
        }),
      );
      setBusy("Saving…");
      await portalFetch(path, {
        customerId,
        ...allowed,
        backupConsentSig,
        maxAmount: terms.amount,
        consentDeadline: deadline,
        permitValue: terms.backup.permitValue,
        permitDeadline: deadline,
        ...splitSignature(permit),
      });
      onAdded();
    });

  const validAddress = /^0x[0-9a-fA-F]{40}$/.test(wallet.trim());
  return (
    <Dialog open onOpenChange={() => !busy && onClose()}>
      <DialogContent
        className="border-border bg-surface-1 sm:max-w-[440px]"
        // The wallet picker opens on top of this dialog and is not part of it.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Add a backup wallet</DialogTitle>
          <DialogDescription>
            It pays when your first wallet cannot, at most {price} each time. Both wallets have to
            agree. Signing is free.
          </DialogDescription>
        </DialogHeader>
        {allowed ? (
          <p className="text-sm">
            <strong className="font-medium">Step 2 of 2.</strong> Now connect the backup wallet{" "}
            <span className="font-mono">{truncateAddress(allowed.backup)}</span> and sign twice.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm">
              <strong className="font-medium">Step 1 of 2.</strong> Connect the wallet that pays now
              and allow the backup.
            </p>
            <Label htmlFor="backup-address">Address of the backup wallet</Label>
            <Input
              id="backup-address"
              value={wallet}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              onChange={(event) => setWallet(event.target.value)}
            />
          </div>
        )}
        {address && (
          <p className="text-xs text-foreground-muted">
            Connected: <span className="font-mono">{truncateAddress(address)}</span>{" "}
            <button
              type="button"
              className="rounded-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void open()}
              disabled={busy !== null}
            >
              Change
            </button>
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
            Not now
          </Button>
          {address ? (
            <Button onClick={allowed ? agree : allow} disabled={busy !== null || !validAddress}>
              {busy ?? (allowed ? "Sign and add" : "Allow backup")}
            </Button>
          ) : (
            <Button onClick={() => void open()}>Connect wallet</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
