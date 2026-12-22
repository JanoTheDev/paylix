"use client";

import { useCallback, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-message";
import type { Answer, CheckoutApi } from "./checkout-api";
import type { BuyerDetails, BuyerField } from "./types";

const INPUTS: Record<
  BuyerField,
  React.ComponentProps<typeof Input> & { label: string; hint?: string }
> = {
  firstName: { label: "First name", autoComplete: "given-name", maxLength: 100 },
  lastName: { label: "Last name", autoComplete: "family-name", maxLength: 100 },
  email: { label: "Email", type: "email", autoComplete: "email", maxLength: 254 },
  phone: { label: "Phone", type: "tel", autoComplete: "tel", maxLength: 32 },
  country: {
    label: "Country",
    hint: "Two letters, for example DE or US",
    autoComplete: "country",
    autoCapitalize: "characters",
    maxLength: 2,
  },
  taxId: { label: "Tax or VAT number (optional)", maxLength: 64 },
};

/**
 * Keeps what the buyer types and stores it when they leave a field. `save`
 * stores whatever is still open and answers false when that failed.
 */
export function useBuyerDetails(options: {
  api: CheckoutApi;
  fields: BuyerField[];
  initial: BuyerDetails;
  onSaved: (answer: Answer) => void;
}) {
  const { api, fields, onSaved } = options;
  const [values, setValues] = useState(options.initial);
  const [error, setError] = useState<string | null>(null);
  /** The email address the server has; it decides about a free trial. */
  const [savedEmail, setSavedEmail] = useState(options.initial.email);
  const current = useRef(options.initial);
  const saved = useRef(options.initial);
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  const change = (field: BuyerField, value: string) => {
    current.current = {
      ...current.current,
      [field]: field === "country" ? value.toUpperCase() : value,
    };
    setValues(current.current);
  };

  const save = useCallback((): Promise<boolean> => {
    const store = async (): Promise<boolean> => {
      const wanted = current.current;
      const dirty = fields.filter((f) => wanted[f].trim() !== saved.current[f].trim());
      if (dirty.length === 0) {
        setError(null);
        return true;
      }
      const customer = Object.fromEntries(dirty.map((f) => [f, wanted[f].trim()]));
      try {
        const answer = await api.request("", "PATCH", { customer });
        if (!answer.ok) {
          setError(errorMessage(answer.body, "Your details could not be saved."));
          return false;
        }
        saved.current = { ...saved.current, ...customer };
        setSavedEmail(saved.current.email);
        setError(null);
        onSaved(answer);
        return true;
      } catch (err) {
        setError(errorMessage(err, "Your details could not be saved."));
        return false;
      }
    };
    // One after the other, so an older answer cannot replace a newer total.
    queue.current = queue.current.then(store);
    return queue.current;
  }, [api, fields, onSaved]);

  return { values, change, save, error, savedEmail };
}

export function BuyerForm({
  fields,
  required,
  details,
  disabled,
}: {
  fields: BuyerField[];
  required: BuyerField[];
  details: ReturnType<typeof useBuyerDetails>;
  disabled: boolean;
}) {
  if (fields.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {fields.map((field) => {
        const { label, hint, ...input } = INPUTS[field];
        const id = `checkout-${field}`;
        return (
          <div key={field} className="space-y-1.5">
            <Label htmlFor={id}>{label}</Label>
            <Input
              {...input}
              id={id}
              name={field}
              value={details.values[field]}
              onChange={(e) => details.change(field, e.target.value)}
              onBlur={() => void details.save()}
              required={required.includes(field)}
              aria-describedby={hint ? `${id}-hint` : undefined}
              disabled={disabled}
            />
            {hint && (
              <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                {hint}
              </p>
            )}
          </div>
        );
      })}
      {details.error && (
        <p role="alert" className="text-xs text-destructive">
          {details.error}
        </p>
      )}
    </div>
  );
}
