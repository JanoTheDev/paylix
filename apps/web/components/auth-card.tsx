import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** The frame of every page for people who are not signed in. */
export function AuthCard({
  title,
  description,
  error,
  children,
  footer,
}: {
  title: string;
  description: string;
  error?: string;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="flex flex-col gap-6">
      <div className="flex items-center justify-center">
        <span className="font-mono text-sm font-semibold tracking-tight">paylix</span>
      </div>
      <Card className="border-border bg-surface-1">
        <CardHeader>
          <CardTitle className="text-xl font-semibold tracking-tight">
            <h1>{title}</h1>
          </CardTitle>
          <CardDescription className="break-words text-foreground-muted">{description}</CardDescription>
        </CardHeader>
        {(error || children) && (
          <CardContent className="flex flex-col gap-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {children}
          </CardContent>
        )}
      </Card>
      {footer && <p className="text-center text-sm text-foreground-muted">{footer}</p>}
    </main>
  );
}

export const authLinkClass = "text-foreground transition-colors hover:text-primary";
