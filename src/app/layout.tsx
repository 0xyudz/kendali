import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "./globals.css";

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
  themeColor: "#e8ebe6",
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
