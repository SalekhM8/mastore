import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { insertWebhookReceipt } from "@/db/webhook-events";
import { CHANNELS } from "@/domain/channels/types";
import { eventIdInBody, refuseUnsigned } from "@/jobs/connectors";
import { runSoon } from "@/jobs/runner";
import { processWebhookNow } from "@/jobs/webhook-ingest";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";

/** Long enough for work started after the response (an import, sends to marketplaces) to finish. */
export const maxDuration = 300;

/**
 * Webhook ingress. Does exactly four things: read the raw body, store a receipt, hand it to the
 * job runner, return 200. Verification and all logic happen in the ingest job, after the response.
 * See docs/reliability-and-operations.md section 4.
 *
 * The exceptions: eBay's marketplace account deletion challenge on GET, which must be answered
 * synchronously, and Shopify's signature, which must be refused with a 401 before the ack.
 */

const ChannelParam = z.enum([...CHANNELS, "stripe"]);

/**
 * The vendor's headers, kept with the receipt for signature checks and debugging. Hosting-platform
 * headers are dropped: on Vercel they carry short-lived platform tokens that must never be stored.
 */
function headersToRecord(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    const key = k.toLowerCase();
    if (key.startsWith("x-vercel-") || key === "forwarded" || key === "cookie") return;
    out[key] = v;
  });
  return out;
}

/** Best-effort external id from the body so vendor retries dedupe at the receipt. */
function externalEventId(channel: string, body: string, headers: Record<string, string>): string {
  // Wix sends a signed token, not JSON. Its retries may be signed afresh, so the id comes from what
  // the event says, not from the bytes.
  // Shopify and WooCommerce name the event in headers.
  const own = eventIdInBody(channel, body, headers);
  if (own) return own;
  // Etsy stamps every delivery, retries included, with the same webhook-id.
  if (headers["webhook-id"]) return `${channel}:${headers["webhook-id"]}`;
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    // Depop reuses one id per order across event types, so the event type and time make it unique.
    if (channel === "depop" && typeof j.id === "string") return `${j.id}:${j.event_type}:${j.created_at}`;
    const notif = j.notification as Record<string, unknown> | undefined;
    const meta = j.NotificationMetadata as Record<string, unknown> | undefined; // Amazon
    const candidates = [
      notif?.notificationId,
      meta?.NotificationId,
      j.tts_notification_id, // TikTok Shop
      j.id,
      j.event_id,
      j.eventId,
      j.notificationId,
    ];
    const found = candidates.find((c): c is string => typeof c === "string" && c.length > 0);
    if (found) return found;
  } catch {
    // not JSON; fall through
  }
  const sig =
    headers["x-ebay-signature"] ??
    headers["x-mastore-signature"] ??
    headers["webhook-signature"] ??
    (channel === "tiktok" ? headers.authorization : undefined) ??
    headers["x-depop-signature"] ??
    headers["stripe-signature"] ??
    "";
  return `${channel}:${createHash("sha256").update(body).update(sig).digest("hex")}`;
}

export async function GET(request: Request, ctx: { params: Promise<{ channel: string }> }): Promise<Response> {
  const { channel } = await ctx.params;
  const url = new URL(request.url);
  const challenge = url.searchParams.get("challenge_code");
  if (channel === "ebay" && challenge) {
    const token = env().EBAY_DELETION_VERIFICATION_TOKEN;
    if (!token) return new Response("verification token not configured", { status: 503 });
    const endpoint = `${env().APP_URL}/api/webhooks/ebay`;
    const hash = createHash("sha256").update(challenge).update(token).update(endpoint).digest("hex");
    return Response.json({ challengeResponse: hash }, { status: 200 });
  }
  return new Response("method not allowed", { status: 405 });
}

export async function POST(request: Request, ctx: { params: Promise<{ channel: string }> }): Promise<Response> {
  const { channel: raw } = await ctx.params;
  const parsed = ChannelParam.safeParse(raw);
  if (!parsed.success) return new Response("unknown channel", { status: 404 });
  const channel = parsed.data;
  const requestId = randomUUID();
  const log = withContext({ channel, requestId });

  const body = await request.text();
  if (body.length > 1_000_000) return new Response("payload too large", { status: 413 });
  const headers = headersToRecord(request.headers);
  // Shopify must hear a 401 for an unsigned delivery (its privacy webhooks are tested for it), so its
  // signature, one HMAC, is checked before anything is stored. Every other channel is checked later.
  if (refuseUnsigned(channel, body, headers)) {
    log.warn("unsigned webhook refused");
    return new Response("unauthorised", { status: 401 });
  }
  const sourceIp = headers["x-forwarded-for"]?.split(",")[0]?.trim() ?? null;
  const id = externalEventId(channel, body, headers);

  let receiptId: string | null;
  try {
    receiptId = await insertWebhookReceipt({ channel, externalEventId: id, headers, body, sourceIp });
  } catch (e) {
    log.error({ err: e }, "webhook receipt insert failed");
    return new Response("try again", { status: 503 });
  }
  if (!receiptId) {
    log.info({ externalEventId: id }, "duplicate webhook delivery");
    return new Response(null, { status: 200 });
  }
  // Processed after the ack. The receipt is stored, so if this run is lost the job runner's tick
  // processes it within a minute or two.
  await runSoon(`webhook:${receiptId}`, () => processWebhookNow(receiptId as string));
  return new Response(null, { status: 200 });
}
