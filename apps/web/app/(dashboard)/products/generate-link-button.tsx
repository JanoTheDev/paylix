"use client";

import { useState } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CopyIconButton } from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { errorMessage } from "@/lib/error-message";

export function GenerateLinkButton({ productId }: { productId: string }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpenChange = (v: boolean) => {
    setOpen(v);
    if (v) {
      handleGenerate();
    } else {
      setUrl(null);
      setError(null);
    }
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch("/api/checkout-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setError(errorMessage(data, "The link could not be made. Please try again."));
        return;
      }
      setUrl(data.url);
      // Checkout Links may be kept from a visit just before, without this link.
      refresh();
    } catch (err) {
      setError(errorMessage(err, "The link could not be made. Please try again."));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => handleOpenChange(true)}
        aria-label="Generate checkout link"
        title="Generate checkout link"
      >
        <Link2 size={16} strokeWidth={1.5} />
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Checkout Link</DialogTitle>
          <DialogDescription>
            One link takes one payment. For a link that many people can use, make a payment link.
          </DialogDescription>
        </DialogHeader>

        {generating && (
          <p className="text-sm text-muted-foreground">Generating...</p>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {url && (
          <div className="space-y-2">
            <span className="text-xs font-medium text-muted-foreground">
              Checkout URL
            </span>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
              <span className="flex-1 truncate font-mono text-[13px] text-foreground">
                {url}
              </span>
              <CopyIconButton value={url} label="Copy link" />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
