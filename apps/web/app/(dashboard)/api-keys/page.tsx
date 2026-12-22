"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  PageShell,
  PageHeader,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingState,
  SecretRevealDialog,
  ConfirmDialog,
  ActionMenu,
  col,
} from "@/components/paykit";
import type { ActionItem } from "@/components/paykit";
import { useWorkspace } from "@/components/workspace";
import { errorMessage } from "@/lib/error-message";

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  type: "publishable" | "secret";
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  previousKeyPrefix: string | null;
  rotatedAt: string | null;
  expiresAt: string | null;
}

type ApiKeyRow = {
  id: string;
  name: string;
  prefixDisplay: string;
  type: "publishable" | "secret";
  state: "active" | "revoked";
  lastUsedAt: Date | null;
  createdAt: Date;
  isActive: boolean;
  previousKeyPrefix: string | null;
  expiresAt: Date | null;
};

type GraceOption = "none" | "24h" | "7d";

export default function ApiKeysPage() {
  const canManage = useWorkspace().role !== "member";
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [rotateId, setRotateId] = useState<string | null>(null);
  const [rotateGrace, setRotateGrace] = useState<GraceOption>("24h");
  const [rotating, setRotating] = useState(false);

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/keys");
      const body = await res.json();
      if (!res.ok) throw body;
      setKeys(body);
    } catch (err) {
      setLoadError(errorMessage(err, "Could not load your API keys."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchKeys();
  }, [fetchKeys]);

  async function handleCreate() {
    if (!newKeyName.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newKeyName, type: "secret" }),
      });
      if (res.ok) {
        const data = await res.json();
        setCreatedKey(data.key);
        setCreateOpen(false);
        setNewKeyName("");
        fetchKeys();
        toast.success("API key created");
      } else {
        throw await res.json().catch(() => null);
      }
    } catch (err) {
      toast.error(errorMessage(err, "Could not create the API key. Please try again."));
    } finally {
      setCreating(false);
    }
  }

  async function handleRotate() {
    if (!rotateId) return;
    setRotating(true);
    try {
      const res = await fetch(`/api/keys/${rotateId}/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grace: rotateGrace }),
      });
      if (res.ok) {
        const data = await res.json();
        setRotateId(null);
        setCreatedKey(data.key);
        fetchKeys();
        toast.success(
          rotateGrace === "none"
            ? "Key rotated. Previous secret revoked immediately."
            : `Key rotated. Previous secret stays valid for ${rotateGrace}.`,
        );
      } else {
        throw await res.json().catch(() => null);
      }
    } catch (err) {
      toast.error(errorMessage(err, "Could not rotate the API key. Please try again."));
    } finally {
      setRotating(false);
    }
  }

  async function handleRevoke() {
    const res = await fetch(`/api/keys/${revokeId}`, { method: "DELETE" });
    if (!res.ok) throw await res.json().catch(() => null);
    fetchKeys();
    toast.success("API key revoked");
  }

  const rows: ApiKeyRow[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    prefixDisplay: `${k.prefix}…`,
    type: k.type,
    state: k.isActive ? "active" : "revoked",
    lastUsedAt: k.lastUsedAt ? new Date(k.lastUsedAt) : null,
    createdAt: new Date(k.createdAt),
    isActive: k.isActive,
    previousKeyPrefix: k.previousKeyPrefix,
    expiresAt: k.expiresAt ? new Date(k.expiresAt) : null,
  }));

  const columns: ColumnDef<ApiKeyRow, unknown>[] = [
    col.text<ApiKeyRow>("name", "Name"),
    col.mono<ApiKeyRow>("prefixDisplay", "Prefix"),
    {
      accessorKey: "type",
      header: "Type",
      cell: ({ row }) => (
        <Badge
          variant={row.original.type === "publishable" ? "info" : "warning"}
        >
          {row.original.type === "publishable" ? "Publishable" : "Secret"}
        </Badge>
      ),
    },
    col.status<ApiKeyRow>("state", "Status", "apiKey"),
    col.date<ApiKeyRow>("lastUsedAt", "Last Used"),
    col.date<ApiKeyRow>("createdAt", "Created"),
    col.actions<ApiKeyRow>((row) => {
      if (!row.isActive || !canManage) return null;
      const items: ActionItem[] = [
        {
          label: "Rotate",
          onSelect: () => {
            setRotateGrace("24h");
            setRotateId(row.id);
          },
        },
        {
          label: "Revoke",
          variant: "destructive",
          onSelect: () => setRevokeId(row.id),
        },
      ];
      return <ActionMenu items={items} />;
    }),
  ];

  return (
    <PageShell>
      <PageHeader
        title="API Keys"
        description="Keys your own server uses to talk to Paylix. Never put one in a web page or an app."
        action={canManage && <Button onClick={() => setCreateOpen(true)}>Generate Key</Button>}
      />

      {loading ? (
        <LoadingState variant="table" />
      ) : loadError ? (
        <ErrorState description={loadError} onRetry={fetchKeys} />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          emptyState={
            <EmptyState
              title="No API keys yet"
              description={
                canManage
                  ? "Generate your first key to start making API calls."
                  : "Only an owner or admin can create one."
              }
              action={canManage &&
                <Button variant="outline" onClick={() => setCreateOpen(true)}>
                  Generate your first key
                </Button>
              }
            />
          }
        />
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Generate API Key</DialogTitle>
            <DialogDescription>A name helps you to find the key again later.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="key-name">Name</Label>
              <Input
                id="key-name"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="e.g. Production Backend"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleCreate}
              disabled={creating || !newKeyName.trim()}
            >
              {creating ? "Generating…" : "Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SecretRevealDialog
        open={createdKey !== null}
        onOpenChange={(v) => !v && setCreatedKey(null)}
        title="Key Created"
        description="Copy and store this key securely. It won't be shown again."
        secret={createdKey ?? ""}
        onAcknowledge={() => setCreatedKey(null)}
      />

      <Dialog open={rotateId !== null} onOpenChange={(v) => !v && setRotateId(null)}>
        <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Rotate API Key</DialogTitle>
            <DialogDescription>
              A new secret is generated. The existing secret keeps working for
              the grace period, then stops.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="rotate-grace">Grace period</Label>
            <Select
              value={rotateGrace}
              onValueChange={(v) => setRotateGrace(v as GraceOption)}
            >
              <SelectTrigger id="rotate-grace">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Revoke immediately</SelectItem>
                <SelectItem value="24h">24 hours</SelectItem>
                <SelectItem value="7d">7 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRotateId(null)}>
              Cancel
            </Button>
            <Button onClick={handleRotate} disabled={rotating}>
              {rotating ? "Rotating…" : "Rotate Key"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={revokeId !== null}
        onOpenChange={(v) => !v && setRevokeId(null)}
        title="Revoke API Key"
        description="This cannot be undone. Any integrations using this key will stop working immediately."
        confirmLabel="Revoke Key"
        variant="destructive"
        onConfirm={handleRevoke}
      />
    </PageShell>
  );
}
