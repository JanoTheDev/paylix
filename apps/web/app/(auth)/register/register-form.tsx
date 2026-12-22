"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { signUp } from "@/lib/auth-client";
import { errorMessage } from "@/lib/error-message";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100, "Name is too long"),
  email: z.string().email("Invalid email"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
});

type FormValues = z.infer<typeof schema>;

const FIELDS = [
  { name: "name", label: "Name", type: "text", placeholder: "Your name", autoComplete: "name" },
  { name: "email", label: "Email", type: "email", placeholder: "you@example.com", autoComplete: "email" },
  { name: "password", label: "Password", type: "password", placeholder: "••••••••", autoComplete: "new-password" },
] as const;

export function RegisterForm({
  target,
  email,
  footer,
}: {
  target: string;
  email: string;
  footer: ReactNode;
}) {
  const [error, setError] = useState("");
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", email, password: "" },
  });

  async function onSubmit(values: FormValues) {
    setError("");
    try {
      // The address in the confirmation mail leads back here, to the invitation too.
      const result = await signUp.email({ ...values, callbackURL: target });
      if (result.error) setError(errorMessage(result.error, "Registration failed"));
      else window.location.assign(target);
    } catch (err) {
      setError(errorMessage(err, "Something went wrong. Please try again."));
    }
  }

  return (
    <AuthCard title="Create account" description="Get started with Paylix" error={error} footer={footer}>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} method="post" className="flex flex-col gap-4">
          {FIELDS.map(({ name, label, ...input }) => (
            <FormField
              key={name}
              control={form.control}
              name={name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{label}</FormLabel>
                  <FormControl>
                    <Input {...input} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
          <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? "Creating account…" : "Create account"}
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}
