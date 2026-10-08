import type { Metadata, Viewport } from "next";
import "./globals.css";
import { jakarta } from "@/lib/fonts";

export const metadata: Metadata = {
  title: { default: "Mastore", template: "%s · Mastore" },
  description:
    "List once. Sell everywhere. One catalogue and one stock count for eBay, Amazon, TikTok Shop, Etsy and Depop.",
};

export const viewport: Viewport = { themeColor: "#FCF1DE" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${jakarta.variable} h-full`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
