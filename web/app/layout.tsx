import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BountyVerdict — Evidence-first Web3 bounty triage",
  description:
    "Analyze public GitHub issues for reward evidence, competing work, and claimability before you spend time coding.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  openGraph: {
    title: "BountyVerdict",
    description:
      "Evidence-first triage for public GitHub bounties. No wallet connection. No payment.",
    type: "website",
  },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#090d0d",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
