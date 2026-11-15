import type { NextConfig } from "next";

/** Security headers from docs/security-and-compliance.md section 7. CSP is report-only until the first connector is live. */
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy-Report-Only",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://connect.facebook.net https://analytics.tiktok.com https://*.posthog.com; style-src 'self' 'unsafe-inline'; connect-src 'self' https://*.supabase.co http://127.0.0.1:54321 https://www.facebook.com https://*.tiktok.com https://*.tiktokw.us https://*.posthog.com; img-src 'self' data: https://*.supabase.co https://i.ebayimg.com https://www.facebook.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["pino", "pino-pretty", "postgres"],
  experimental: {
    // Going back to a page seen in the last 30 seconds is instant. Pages stay current anyway: every
    // action revalidates what it changed, and LiveRefresh refreshes on stock, listing and activity
    // changes. A page fully loaded ahead (hovering a sidebar link) is kept a minute, not five.
    staleTimes: { dynamic: 30, static: 60 },
  },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
