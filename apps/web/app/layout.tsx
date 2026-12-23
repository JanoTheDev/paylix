import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { RefreshProvider } from "@/components/refresh";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Paylix — Crypto Payment Dashboard",
  description: "Accept USDC payments and subscriptions. Open source.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`dark ${geistSans.variable} ${geistMono.variable}`}>
      <body className="bg-background text-foreground antialiased min-h-screen">
        <RefreshProvider>{children}</RefreshProvider>
        <Toaster />
      </body>
    </html>
  );
}
