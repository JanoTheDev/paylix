"use client";

import { useAppKit, useDisconnect } from "@reown/appkit/react";
import { useRef, useState } from "react";
import { erc20Abi } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { AddressText } from "@/components/paykit";
import { Web3Providers } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { baseUnitsPerCent } from "@/lib/amounts";
import { formatAmount } from "@/lib/format";
import type { RefundPayment, RefundToken } from "./refund-form";
import { whileAlone } from "./sent-refund";

interface Props {
  payment: RefundPayment;
  token: RefundToken;
  /** NULL while the amount is not valid. */
  cents: number | null;
  recording: boolean;
  onError: (message: string | null) => void;
  /** Right before the wallet opens. Gives the reason when it must stay closed. */
  onStart: () => Promise<string | null>;
  /** This try sent nothing. */
  onCancelled: () => void;
  onSent: (txHash: string) => void;
  onMined: (txHash: string) => void;
}

export default function RefundWallet(props: Props) {
  return (
    <Web3Providers>
      <SendButton {...props} />
    </Web3Providers>
  );
}

function rejected(err: unknown): boolean {
  for (let e = err, depth = 0; e && typeof e === "object" && depth < 10; depth++) {
    const { name, code, cause } = e as { name?: string; code?: unknown; cause?: unknown };
    if (name === "UserRejectedRequestError" || code === 4001 || code === 5000) return true;
    e = cause;
  }
  return false;
}

function SendButton({ payment, token, cents, recording, ...on }: Props) {
  const { open } = useAppKit();
  const { disconnect } = useDisconnect();
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: token.chainId });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const [step, setStep] = useState<string | null>(null);
  const sending = useRef(false);

  if (!address) {
    return (
      <Button className="w-full" onClick={() => open()}>
        Connect your wallet
      </Button>
    );
  }
  if (address.toLowerCase() !== payment.merchant.toLowerCase()) {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-sm text-destructive">
          The connected wallet is <AddressText address={address} />. A refund must come from the
          wallet that received the payment, <AddressText address={payment.merchant} />.
        </p>
        <Button variant="outline" onClick={() => disconnect()}>
          Use another wallet
        </Button>
      </div>
    );
  }

  async function send() {
    if (sending.current) return;
    sending.current = true;
    on.onError(null);
    try {
      if (!(await whileAlone(payment.id, transfer))) {
        on.onError("A refund of this payment is being sent in another tab. Finish it there.");
      }
    } finally {
      sending.current = false;
      setStep(null);
    }
  }

  async function transfer() {
    if (cents === null || !client || !address) return;
    const value = BigInt(cents) * baseUnitsPerCent(token.decimals);
    // Until the wallet is asked nothing can have been sent.
    let asked = false;
    let sent = false;
    try {
      if (chainId !== token.chainId) {
        setStep(`Switch your wallet to ${token.networkName}`);
        await switchChainAsync({ chainId: token.chainId });
      }
      setStep("Checking your balance…");
      const [balance, forFees] = await Promise.all([
        client.readContract({
          address: token.address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [address],
        }),
        client.getBalance({ address }),
      ]);
      if (balance < value) {
        on.onError(`Your wallet holds too little ${token.symbol} on ${token.networkName}.`);
        return;
      }
      if (forFees === 0n) {
        on.onError(
          `Your wallet needs some ${client.chain.nativeCurrency.symbol} on ${token.networkName} to pay the network fee of the transfer. Nothing was sent.`,
        );
        return;
      }
      const stop = await on.onStart();
      if (stop) {
        on.onError(stop);
        return;
      }
      asked = true;
      setStep("Confirm the transfer in your wallet");
      const hash = await writeContractAsync({
        address: token.address,
        abi: erc20Abi,
        functionName: "transfer",
        args: [payment.buyer, value],
        chainId: token.chainId,
        account: address,
      });
      sent = true;
      on.onSent(hash);
      setStep("Waiting for the network…");
      // A wallet can speed a transfer up, which gives it another hash.
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.transactionHash !== hash) on.onSent(receipt.transactionHash);
      on.onMined(receipt.transactionHash);
    } catch (err) {
      if (rejected(err)) {
        if (asked) on.onCancelled();
        on.onError("You cancelled in your wallet, so this transfer was not sent.");
      } else if (sent) {
        on.onError(
          "The transfer was sent, but the network has not confirmed it yet. Do not send it again. Record it here in a moment.",
        );
      } else if (asked) {
        on.onError(
          "The wallet gave no clear answer. Look in your wallet whether the transfer was sent before you try again.",
        );
      } else {
        on.onError(`The network did not answer. Nothing was sent. Please try again.`);
      }
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button onClick={send} disabled={cents === null || step !== null || recording}>
        {recording
          ? "Checking the transfer…"
          : (step ?? (cents === null ? "Enter an amount" : `Send ${formatAmount(cents)} in ${token.symbol}`))}
      </Button>
      <p className="text-xs text-foreground-muted">
        Connected: <AddressText address={address} />.{" "}
        <button type="button" className="underline" onClick={() => disconnect()}>
          Disconnect
        </button>
      </p>
    </div>
  );
}
