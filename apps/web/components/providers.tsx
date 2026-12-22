"use client";

import { createAppKit } from "@reown/appkit/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, type Config } from "wagmi";
import { projectId, networks, wagmiAdapter, metadata } from "@/lib/wagmi";

const queryClient = new QueryClient();

// Initialize AppKit ONCE at module scope
createAppKit({
  adapters: [wagmiAdapter],
  networks,
  projectId,
  metadata,
  // Base Account is a smart wallet, whose signatures the contracts cannot check.
  enableCoinbase: false,
  features: {
    analytics: false,
    email: false,
    socials: false,
    emailShowWallets: true,
    // Nobody swaps, buys or sends coins from a checkout, and each is a download.
    swaps: false,
    onramp: false,
    send: false,
    receive: false,
    history: false,
  },
});

export function Web3Providers({ children }: { children: React.ReactNode }) {
  return (
    <WagmiProvider config={wagmiAdapter.wagmiConfig as Config}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  );
}
