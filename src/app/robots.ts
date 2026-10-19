import type { MetadataRoute } from "next";

/** Public pages are crawlable; the app, sign-in flows and APIs are not. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ["/app", "/api", "/connect", "/oauth", "/invite", "/feedback", "/auth"] },
    ],
    sitemap: "https://mastorehq.com/sitemap.xml",
  };
}
