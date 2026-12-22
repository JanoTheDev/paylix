"use client";

import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import { useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";

const EVENTS = Object.entries(WEBHOOK_EVENTS);

/** Address and events of an endpoint, inside a dialog. `onSave` throws when it fails. */
export function EndpointForm({
  url: savedUrl = "",
  events: savedEvents = [],
  saveLabel,
  onSave,
  onCancel,
}: {
  url?: string;
  events?: string[];
  saveLabel: string;
  onSave: (values: { url: string; events: string[] }) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(savedUrl);
  const [events, setEvents] = useState(savedEvents);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setSaving(true);
    setError("");
    try {
      await onSave({ url: url.trim(), events });
    } catch (err) {
      setError(errorMessage(err, "The endpoint could not be saved."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>Endpoint URL</Label>
        <Input
          id={id}
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/webhooks"
          className="font-mono"
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 flex w-full items-center justify-between text-sm font-medium">
          Events
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              setEvents(events.length === EVENTS.length ? [] : EVENTS.map(([name]) => name))
            }
          >
            {events.length === EVENTS.length ? "Select none" : "Select all"}
          </Button>
        </legend>
        <div className="flex max-h-[320px] flex-col gap-1 overflow-y-auto rounded-md border border-border bg-surface-2/40 p-1">
          {EVENTS.map(([name, event]) => (
            <label
              key={name}
              className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 transition-colors hover:bg-surface-2"
            >
              <input
                type="checkbox"
                checked={events.includes(name)}
                onChange={() =>
                  setEvents((now) =>
                    now.includes(name) ? now.filter((e) => e !== name) : [...now, name],
                  )
                }
                className="mt-0.5 size-4 rounded border-border bg-surface-2 text-primary focus:ring-primary/20"
              />
              <span className="flex flex-col">
                <span className="text-sm text-foreground">{event.label}</span>
                <span className="font-mono text-xs text-foreground-muted">{name}</span>
                <span className="text-xs text-foreground-muted">{event.summary}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !url.trim() || events.length === 0}>
          {saving ? "Saving…" : saveLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
