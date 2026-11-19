import { z } from "zod";

/**
 * Every environment variable the app reads, validated once at boot. Anything not listed here
 * does not exist as far as the code is concerned. See docs/engineering-standards.md section 8.
 */
const serverSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  /** Base64, 32 bytes. Master key for envelope encryption of channel credentials. */
  CREDENTIALS_MASTER_KEY: z.string().min(40),
  CREDENTIALS_MASTER_KEY_ID: z.string().default("k1"),
  /** Shared with Supabase Vault (jobs_tick_secret): pg_cron sends it to /api/jobs/tick. */
  JOBS_CRON_SECRET: z.string().min(32).optional(),
  /** PostHog project token (public by design) and region host. Unset means no usage analytics. */
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_HOST: z.string().url().default("https://us.i.posthog.com"),
  EBAY_CLIENT_ID: z.string().optional(),
  EBAY_CLIENT_SECRET: z.string().optional(),
  EBAY_RUNAME: z.string().optional(),
  EBAY_DEV_ID: z.string().optional(),
  EBAY_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  EBAY_DELETION_VERIFICATION_TOKEN: z.string().min(32).max(80).optional(),
  AMAZON_CLIENT_ID: z.string().optional(),
  AMAZON_CLIENT_SECRET: z.string().optional(),
  AMAZON_APP_ID: z.string().optional(),
  AMAZON_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  /** True while the app is Draft in the Solution Provider Portal: consent URLs carry version=beta. */
  AMAZON_APP_DRAFT: z
    .enum(["0", "1", "true", "false"])
    .default("1")
    .transform((v) => v === "1" || v === "true"),
  /** Shared secret the AWS forwarder signs notification bodies with. */
  AMAZON_FORWARD_SECRET: z.string().min(32).optional(),
  AMAZON_NOTIFICATION_DESTINATION_ID: z.string().optional(),
  ETSY_KEYSTRING: z.string().optional(),
  ETSY_SHARED_SECRET: z.string().optional(),
  /** Signing secret from Etsy's webhook portal (whsec_…). */
  ETSY_WEBHOOK_SECRET: z.string().optional(),
  TIKTOK_APP_KEY: z.string().optional(),
  TIKTOK_APP_SECRET: z.string().optional(),
  /** Service id of the app in Partner Center, used in the seller authorisation link. */
  TIKTOK_SERVICE_ID: z.string().optional(),
  TIKTOK_ENV: z.enum(["sandbox", "production"]).default("production"),
  /**
   * "1" once TikTok has approved the app for publishing. Until then only TikTok's development shops
   * can authorise it, so sellers see TikTok Shop as coming soon (billing-exempt workspaces can still connect).
   */
  TIKTOK_APP_PUBLISHED: z
    .enum(["0", "1", "true", "false"])
    .default("0")
    .transform((v) => v === "1" || v === "true"),
  DEPOP_CLIENT_ID: z.string().optional(),
  DEPOP_CLIENT_SECRET: z.string().optional(),
  DEPOP_ENV: z.enum(["staging", "production"]).default("staging"),
  /** Secret returned once by POST /api/v1/webhooks/ when the endpoint was registered. */
  DEPOP_WEBHOOK_SECRET: z.string().optional(),
  /** Sellers paste their own OnBuy keys; this is only the partner token OnBuy issues to listed integrations. */
  ONBUY_PROVIDER_TOKEN: z.string().optional(),
  /** OnBuy has no app credentials. "1" turns the channel on. */
  ONBUY_ENABLED: z
    .string()
    .default("1")
    .transform((v) => v === "1" || v === "true"),
  /** Stripe Billing. Unset locally means the billing gate is off and the billing page is read-only. */
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /** Wix: Mastore's own Wix app. Both set means the own-website slot connects Wix sites. */
  WIX_APP_ID: z.string().optional(),
  WIX_APP_SECRET: z.string().optional(),
  /** PEM public key from the Wix app dashboard's Webhooks page; newlines may be written as \\n. */
  WIX_WEBHOOK_PUBLIC_KEY: z.string().optional(),
  /** The share-install-link id, needed while the Wix app is not listed in the App Market. */
  WIX_SHARE_URL_ID: z.string().optional(),
  /** Shopify: Mastore's public app (client id and client secret). Both set means Shopify stores can connect. */
  SHOPIFY_API_KEY: z.string().optional(),
  SHOPIFY_API_SECRET: z.string().optional(),
  APP_URL: z.string().url().default("http://localhost:3000"),
  /** Resend API key for Mastore's own emails (trial, plan, weekly). Unset means emails are skipped and logged. */
  RESEND_API_KEY: z.string().optional(),
  /** Expo's push service: optional, for "enhanced push security" once switched on in the Expo project. */
  EXPO_ACCESS_TOKEN: z.string().optional(),
  /** Sender for those emails. The domain must be verified in Resend. */
  EMAIL_FROM: z.string().default("Mastore <hello@mastorehq.com>"),
  /** Where replies go: the founder's inbox, so "reply to this email" reaches a person. */
  EMAIL_REPLY_TO: z.string().email().optional(),
  /** Optional booking page for the day-1 setup call. Without it the email asks the seller to reply. */
  BOOKING_URL: z.string().url().optional(),
  /** Ad pixels, loaded only after cookie consent (components/tracking). Public by nature. */
  NEXT_PUBLIC_META_PIXEL_ID: z
    .string()
    .regex(/^\d{6,20}$/)
    .optional(),
  NEXT_PUBLIC_TIKTOK_PIXEL_ID: z
    .string()
    .regex(/^[A-Z0-9]{10,30}$/)
    .optional(),
  /** Direct Postgres connection for the job tier and integration tests. Use the pooler URL on Vercel. */
  DATABASE_URL: z.string().url(),
  /** 32 random bytes, base64. Signs OAuth state parameters. */
  OAUTH_STATE_SECRET: z.string().min(40),
  LOG_LEVEL: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | undefined;

export function env(): ServerEnv {
  if (cached) return cached;
  // A blank line in .env counts as unset, not as an empty string.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));
  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new Error(`Invalid environment:\n  ${issues}`);
  }
  cached = parsed.data;
  return cached;
}
