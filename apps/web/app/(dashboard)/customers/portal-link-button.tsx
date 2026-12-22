"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";

export default function PortalLinkButton({ customerUuid }: { customerUuid: string }) {
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleCopy() {
    setLoading(true);
    try {
      const res = await fetch(`/api/customers/${customerUuid}/portal-url`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.url) {
        throw new Error(errorMessage(data, "The link could not be made. Please try again."));
      }
      await navigator.clipboard.writeText(data.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      toast.error(errorMessage(err, "The link could not be copied. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={handleCopy} disabled={loading}>
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? "Copied" : loading ? "Copying…" : "Copy portal link"}
    </Button>
  );
}
