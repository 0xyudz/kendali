import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { BRAND_COLORS } from "@/lib/brand-colors";

export const metadata: Metadata = {
  title: {
    default: "Kendali — Your Money. Your Rules. Your AI.",
    template: "%s · Kendali",
  },
  description:
    "Policy-controlled treasury execution on Stellar. Set on-chain spending rules, approve AI-extracted invoices, and let agents pay only within their mandate.",
  applicationName: "Kendali",
};

export const viewport: Viewport = {
  themeColor: BRAND_COLORS["canvas-soft"],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
