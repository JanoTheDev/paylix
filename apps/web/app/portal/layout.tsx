export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="h-14 border-b border-border">
        <div className="mx-auto flex h-full max-w-[960px] items-center justify-center px-6">
          <span className="text-base font-semibold">Paylix</span>
        </div>
      </header>
      <div className="flex-1">{children}</div>
      <footer className="py-8 text-center text-xs text-muted-foreground">Powered by Paylix</footer>
    </div>
  );
}
