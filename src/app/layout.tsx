import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Pixels } from "@/components/tracking/Pixels";
import { jakarta } from "@/lib/fonts";

const DESCRIPTION =
  "List once. Sell everywhere. One catalogue and one stock count for eBay, Amazon, Etsy, TikTok Shop, WooCommerce and Wix.";

// The tab icon (favicon.ico, icon.png, apple-icon.png) and the link-preview card (opengraph-image.png,
// twitter-image.png) sit beside this file, so every page carries the Mastore mark.
export const metadata: Metadata = {
  // Always the live site: link previews are fetched by other services, which can never reach a local URL.
  metadataBase: new URL("https://mastorehq.com"),
  title: { default: "Mastore", template: "%s · Mastore" },
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "Mastore", title: "Mastore", description: DESCRIPTION, locale: "en_GB" },
  twitter: { card: "summary_large_image", title: "Mastore", description: DESCRIPTION },
};

export const viewport: Viewport = { themeColor: "#FCF1DE" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${jakarta.variable} h-full`}>
      <body className="flex min-h-full flex-col">
        {children}
        <Pixels
          metaId={process.env.NEXT_PUBLIC_META_PIXEL_ID || null}
          tiktokId={process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID || null}
          posthog={
            process.env.NEXT_PUBLIC_POSTHOG_KEY
              ? {
                  key: process.env.NEXT_PUBLIC_POSTHOG_KEY,
                  host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
                }
              : null
          }
        />
      </body>
    </html>
  );
}
