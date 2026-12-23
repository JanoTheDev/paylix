"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import {
  col,
  DataTable,
  EmptyState,
  PageHeader,
  PageShell,
  SecretRevealDialog,
} from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { send } from "@/lib/send";
import { EndpointForm } from "./endpoint-form";

type Row = { id: string; url: string; events: string[]; state: string; createdAt: Date };

const columns: ColumnDef<Row, unknown>[] = [
  col.mono<Row>("url", "URL"),
  {
    accessorKey: "events",
    header: "Events",
    enableSorting: false,
    cell: ({ row }) => {
      const { events } = row.original;
      return (
        <div className="flex flex-wrap gap-1">
          {events.slice(0, 3).map((e) => (
            <Badge key={e}>{e}</Badge>
          ))}
          {events.length > 3 && <Badge title={events.join(", ")}>+{events.length - 3}</Badge>}
        </div>
      );
    },
  },
  col.status<Row>("state", "Status", "webhook"),
  col.date<Row>("createdAt", "Created"),
];

export default function WebhooksView({
  rows,
  canManage,
}: {
  rows: { id: string; url: string; events: string[]; isActive: boolean; createdAt: Date }[];
  canManage: boolean;
}) {
  const refresh = useRefresh();
  const { confirm, dialog } = useConfirmPassword();
  const [createOpen, setCreateOpen] = useState(false);
  const [secret, setSecret] = useState("");

  return (
    <PageShell>
      <PageHeader
        title="Webhooks"
        description="Paylix calls your endpoints when something happens. Open one to see what was sent."
        action={
          canManage && <Button onClick={() => setCreateOpen(true)}>Add endpoint</Button>
        }
      />
      <DataTable
        columns={columns}
        data={rows.map(({ isActive, ...row }) => ({
          ...row,
          state: isActive ? "active" : "disabled",
        }))}
        getRowHref={(row) => `/webhooks/${row.id}`}
        emptyState={
          <EmptyState
            title="No endpoints yet"
            description={
              canManage
                ? "Add an endpoint to start receiving events."
                : "An owner or admin of the team can add one."
            }
          />
        }
      />

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto border-border bg-surface-1 sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Add an endpoint</DialogTitle>
            <DialogDescription>Pick the events it should receive.</DialogDescription>
          </DialogHeader>
          <EndpointForm
            saveLabel="Add endpoint"
            onCancel={() => setCreateOpen(false)}
            onSave={async (values) => {
              const created = await confirm((currentPassword) =>
                send<{ secret: string }>("POST", "/api/webhooks", { ...values, currentPassword }),
              );
              setCreateOpen(false);
              setSecret(created.secret);
              refresh();
            }}
          />
        </DialogContent>
      </Dialog>
      <SecretRevealDialog
        open={secret !== ""}
        onOpenChange={(open) => !open && setSecret("")}
        title="Signing secret"
        description="Your server checks with it that an event really comes from Paylix. If you lose it, make a new one on the page of the endpoint."
        secret={secret}
        onAcknowledge={() => setSecret("")}
      />
      {dialog}
    </PageShell>
  );
}
