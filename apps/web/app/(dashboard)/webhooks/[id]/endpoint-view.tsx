"use client";

import { WEBHOOK_EVENT_NAMES } from "@paylix/config/api-contract";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { FilterBar, FilterSelect } from "@/app/(dashboard)/list-filters";
import {
  ActionMenu,
  col,
  ConfirmDialog,
  CopyIconButton,
  DataTable,
  DetailDrawer,
  EmptyState,
  KeyValueList,
  PageHeader,
  PageShell,
  SecretRevealDialog,
  Section,
  StatusBadge,
} from "@/components/paykit";
import { useRefresh } from "@/components/refresh";
import { useConfirmPassword } from "@/components/settings/confirm-password";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import { formatDate, formatDateTime } from "@/lib/format";
import { send } from "@/lib/send";
import { EndpointForm } from "../endpoint-form";

type Delivery = {
  id: string;
  eventId: string;
  event: string;
  payload: unknown;
  status: "pending" | "delivered" | "failed";
  httpStatus: number | null;
  responseBody: string | null;
  lastError: string | null;
  attempts: number;
  nextRetryAt: Date | null;
  createdAt: Date;
};

/** A test or a replay answers 200 also when the endpoint refused: `status` says it. */
type Sent = { status: "delivered" | "failed" | "pending"; httpStatus?: number | null; error?: string };

function tellResult(sent: Sent) {
  if (sent.status === "delivered") {
    toast.success(`Your endpoint accepted it (${sent.httpStatus ?? "OK"})`);
  } else if (sent.status === "failed") {
    toast.error(`Your endpoint did not accept it: ${sent.error || sent.httpStatus || "no answer"}`);
  } else {
    toast.info("It is waiting to be sent. Look again in a moment.");
  }
}

const columns: ColumnDef<Delivery, unknown>[] = [
  col.mono<Delivery>("event", "Event"),
  col.status<Delivery>("status", "Status", "delivery"),
  col.text<Delivery>("httpStatus", "Answer", { align: "right" }),
  col.text<Delivery>("attempts", "Attempts", { align: "right" }),
  col.dateTime<Delivery>("createdAt", "Created"),
];

const STATUSES = [
  { value: "delivered", label: "Delivered" },
  { value: "pending", label: "Pending" },
  { value: "failed", label: "Failed" },
];
const EVENTS = WEBHOOK_EVENT_NAMES.map((name) => ({ value: name, label: name }));

export default function EndpointView({
  endpoint,
  canManage,
  filtered,
  rows,
  paging,
}: {
  endpoint: { id: string; url: string; events: string[]; isActive: boolean; createdAt: Date };
  canManage: boolean;
  filtered: boolean;
  rows: Delivery[];
  paging: { olderHref: string | null; newestHref: string | null };
}) {
  const router = useRouter();
  const refresh = useRefresh();
  const { confirm, dialog: passwordDialog } = useConfirmPassword();
  const api = `/api/webhooks/${endpoint.id}`;
  const [dialog, setDialog] = useState<"edit" | "test" | "rotate" | "delete" | null>(null);
  const [picked, setPicked] = useState("");
  // The events may have been edited since one was picked.
  const testEvent = endpoint.events.includes(picked) ? picked : endpoint.events[0];
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ value: string; oldUntil: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows.find((row) => row.id === openId);
  const close = () => setDialog(null);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "That did not work. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageShell>
      <div>
        <Button variant="ghost" size="sm" asChild>
          <Link href="/webhooks">
            <ArrowLeft size={16} />
            Back to webhooks
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Webhook endpoint"
        action={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              disabled={!endpoint.isActive}
              onClick={() => setDialog("test")}
            >
              Send test
            </Button>
            {canManage && (
              <ActionMenu
                label="Endpoint actions"
                items={[
                  { label: "Edit", onSelect: () => setDialog("edit") },
                  {
                    label: endpoint.isActive ? "Switch off" : "Switch on",
                    disabled: busy,
                    onSelect: () =>
                      void run(async () => {
                        await send("PATCH", api, { isActive: !endpoint.isActive });
                        toast.success(endpoint.isActive ? "Switched off" : "Switched on");
                      }),
                  },
                  { label: "New signing secret", onSelect: () => setDialog("rotate") },
                  {
                    label: "Delete",
                    variant: "destructive",
                    separatorBefore: true,
                    onSelect: () => setDialog("delete"),
                  },
                ]}
              />
            )}
          </div>
        }
      />
      <div className="rounded-lg border border-border bg-surface-1 px-5 py-2">
        <KeyValueList
          items={[
            { label: "URL", value: <span className="break-all">{endpoint.url}</span>, mono: true },
            {
              label: "Status",
              value: <StatusBadge kind="webhook" status={endpoint.isActive ? "active" : "disabled"} />,
            },
            { label: "Events", value: <span className="[overflow-wrap:anywhere]">{endpoint.events.join(", ")}</span>, mono: true },
            { label: "Created", value: formatDate(endpoint.createdAt) },
          ]}
        />
      </div>

      <Section
        title="Deliveries"
        description="A failed delivery is tried again by itself for a while. Open one to see what was sent and answered."
      >
        <FilterBar>
          <FilterSelect name="status" label="Status" all="All" options={STATUSES} />
          <FilterSelect name="event" label="Event" all="All events" options={EVENTS} />
          <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
            Refresh
          </Button>
        </FilterBar>
        <DataTable
          columns={columns}
          data={rows}
          paging={paging}
          onRowClick={(row) => setOpenId(row.id)}
          emptyState={
            <EmptyState
              title={filtered ? "No deliveries found" : "Nothing was sent yet"}
              description={
                filtered ? "Change or clear the filters." : "Send a test to see how it looks here."
              }
            />
          }
        />
      </Section>

      <DetailDrawer
        open={open !== undefined}
        onOpenChange={(next) => !next && setOpenId(null)}
        title={open?.event ?? "Delivery"}
        description={open && formatDateTime(open.createdAt)}
        footer={
          open && (
            <Button
              disabled={busy || !endpoint.isActive}
              onClick={() =>
                void run(async () =>
                  tellResult(await send<Sent>("POST", `/api/webhooks/deliveries/${open.id}/replay`)),
                )
              }
            >
              {busy ? "Sending…" : "Send again"}
            </Button>
          )
        }
      >
        {open && (
          <div className="flex flex-col gap-6">
            <KeyValueList
              items={[
                { label: "Status", value: <StatusBadge kind="delivery" status={open.status} /> },
                { label: "Answer", value: open.httpStatus ?? "none", mono: true },
                { label: "Attempts", value: open.attempts, mono: true },
                ...(open.nextRetryAt
                  ? [{ label: "Next attempt", value: formatDateTime(open.nextRetryAt) }]
                  : []),
                ...(open.lastError ? [{ label: "Error", value: open.lastError }] : []),
                { label: "Event ID", value: open.eventId, mono: true },
              ]}
            />
            <Code title="What was sent" text={JSON.stringify(open.payload, null, 2)} />
            {open.responseBody && (
              <Code title="What your endpoint answered" text={open.responseBody} />
            )}
          </div>
        )}
      </DetailDrawer>

      <Dialog open={dialog === "edit"} onOpenChange={(next) => !next && close()}>
        <DialogContent className="max-h-[85vh] overflow-y-auto border-border bg-surface-1 sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Edit endpoint</DialogTitle>
            <DialogDescription>The signing secret stays the same.</DialogDescription>
          </DialogHeader>
          <EndpointForm
            url={endpoint.url}
            events={endpoint.events}
            saveLabel="Save"
            onCancel={close}
            onSave={async (values) => {
              await confirm((currentPassword) => send("PATCH", api, { ...values, currentPassword }));
              close();
              toast.success("Endpoint saved");
              refresh();
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "test"} onOpenChange={(next) => !next && close()}>
        <DialogContent className="border-border bg-surface-1 sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Send a test</DialogTitle>
            <DialogDescription>
              Sends an event with made-up data, marked as a test, to this endpoint.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="test-event">Event</Label>
            <select
              id="test-event"
              value={testEvent}
              onChange={(e) => setPicked(e.target.value)}
              className="rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {endpoint.events.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  tellResult(await send<Sent>("POST", `${api}/send-test`, { event: testEvent }));
                  close();
                })
              }
            >
              {busy ? "Sending…" : "Send"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={dialog === "rotate"}
        onOpenChange={(next) => !next && close()}
        title="Make a new signing secret?"
        description="For a short time events are signed with both secrets. Put the new one on your server before the old one ends."
        confirmLabel="Make new secret"
        onConfirm={async () => {
          const made = await confirm((currentPassword) =>
            send<{ secret: string; previousSecretExpiresAt: string }>("POST", `${api}/rotate-secret`, {
              currentPassword,
            }),
          );
          setSecret({ value: made.secret, oldUntil: made.previousSecretExpiresAt });
        }}
      />
      <SecretRevealDialog
        open={secret !== null}
        onOpenChange={(next) => !next && setSecret(null)}
        title="New signing secret"
        description={
          secret ? `The old secret works until ${formatDateTime(secret.oldUntil)}.` : ""
        }
        secret={secret?.value ?? ""}
        onAcknowledge={() => setSecret(null)}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(next) => !next && close()}
        title="Delete this endpoint?"
        description="Nothing more is sent to it, and the list of its deliveries is deleted too."
        confirmLabel="Delete endpoint"
        variant="destructive"
        onConfirm={async () => {
          await send("DELETE", api);
          router.push("/webhooks");
          refresh();
        }}
      />
      {passwordDialog}
    </PageShell>
  );
}

function Code({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{title}</h3>
        <CopyIconButton value={text} label={`Copy: ${title}`} />
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard has to scroll it */}
      <pre tabIndex={0} className="max-h-96 overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs">
        {text}
      </pre>
    </div>
  );
}
