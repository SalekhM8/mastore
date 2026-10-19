import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NormalisedInbound } from "@/domain/channels/types";
import type { RawWebhookRequest, WebhookVerification } from "../contract";
import type { TikTokConfig } from "./config";
import { WebhookBody } from "./schemas";

/**
 * TikTok Shop webhooks. The `Authorization` header is the lowercase hex of
 * HMAC-SHA256(app_secret, app_key + raw body), with no scheme prefix. The body is
 * `{type, tts_notification_id, shop_id, timestamp, data}`; the numeric type is not reliably
 * documented, so the topic is read from the data shape: an order id means an order event, a
 * product id means a listing event.
 */

function lookup(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const direct = headers[name];
  if (direct) return direct;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export function sign(cfg: TikTokConfig, body: string): string {
  return createHmac("sha256", cfg.appSecret).update(`${cfg.appKey}${body}`).digest("hex");
}

/**
 * JSON.parse with TikTok's 19-digit ids kept exact: product, SKU, seller and shop ids can arrive as
 * bare numbers beyond 2^53, which would silently lose their last digits. They become strings.
 */
export function parseBody(raw: string): unknown {
  return JSON.parse(
    raw.replace(/"(product_id|sku_id|seller_id|shop_id|order_id|warehouse_id)":\s*(\d{16,})/g, '"$1":"$2"'),
  );
}

/** The shop the event is about: shop_id, or data.seller_id on seller-level events. */
function shopIdOf(body: { shop_id?: string | undefined; data: Readonly<Record<string, unknown>> }): string | undefined {
  if (body.shop_id) return body.shop_id;
  const s = body.data.seller_id;
  return typeof s === "string" ? s : typeof s === "number" ? String(s) : undefined;
}

export function topicOf(data: Readonly<Record<string, unknown>>): string {
  // Stock changed on TikTok. Only a seller's own edit in Seller Centre is a change Mastore follows:
  // "api_sync" is Mastore's own update echoed back, and order-driven changes arrive as order events.
  if (Array.isArray(data.change_detail) && data.quantity_snapshot_after_change) return "INVENTORY_CHANGE";
  if (typeof data.order_id === "string") {
    if (typeof data.cancel_status === "string" || typeof data.cancel_id === "string")
      return "CANCELLATION_STATUS_CHANGE";
    if (
      typeof data.return_status === "string" ||
      typeof data.return_id === "string" ||
      (typeof data.reverse_event_type === "string" && /RETURN/.test(data.reverse_event_type))
    )
      return "RETURN_STATUS_CHANGE";
    return "ORDER_STATUS_CHANGE";
  }
  if (typeof data.product_id === "string") return "PRODUCT_CHANGE";
  if (typeof data.expire_time === "number" || typeof data.expire_at === "number")
    return "UPCOMING_AUTHORIZATION_EXPIRATION";
  if (typeof data.deauthorize_time === "number" || typeof data.deauthorized_time === "number")
    return "SELLER_DEAUTHORIZATION";
  return "UNKNOWN";
}

export function verify(cfg: TikTokConfig, request: RawWebhookRequest): WebhookVerification {
  let payload: unknown;
  try {
    payload = parseBody(request.rawBody);
  } catch {
    payload = undefined;
  }
  const parsed = WebhookBody.safeParse(payload);
  const externalEventId =
    parsed.success && parsed.data.tts_notification_id
      ? parsed.data.tts_notification_id
      : `unparsed:${createHash("sha256").update(request.rawBody).digest("hex")}`;
  const topic = parsed.success ? topicOf(parsed.data.data) : "UNKNOWN";
  const invalid: WebhookVerification = { valid: false, externalEventId, topic };
  const given = lookup(request.headers, "authorization");
  const shopId = parsed.success ? shopIdOf(parsed.data) : undefined;
  if (!given || !parsed.success || !shopId) return invalid;
  const a = Buffer.from(given.trim(), "utf8");
  const b = Buffer.from(sign(cfg, request.rawBody), "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return invalid;
  const orderId = parsed.data.data.order_id;
  return {
    valid: true,
    externalEventId,
    topic,
    externalAccountId: shopId,
    ...(typeof orderId === "string" ? { externalOrderId: orderId } : {}),
  };
}

/**
 * Order events name the order; the ingest job fetches it. Product events become listing_changed
 * so the snapshot path reads the live quantity and status. Deauthorisation becomes auth_revoked.
 */
export function parseInbound(payload: unknown, topic: string): readonly NormalisedInbound[] {
  const parsed = WebhookBody.safeParse(payload);
  if (!parsed.success) return [];
  const at = new Date((parsed.data.timestamp ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  if (topic === "SELLER_DEAUTHORIZATION") return [{ type: "auth_revoked", occurredAt: at }];
  if (topic === "INVENTORY_CHANGE") {
    const d = parsed.data.data;
    const details = Array.isArray(d.change_detail) ? (d.change_detail as { trigger_source?: unknown }[]) : [];
    const manual = details.some((c) => c.trigger_source === "manual_adjustment");
    const snap = d.quantity_snapshot_after_change as { total_available_quantity?: unknown } | undefined;
    const qty = snap?.total_available_quantity;
    const productId = d.product_id;
    if (!manual || typeof qty !== "number" || typeof productId !== "string") return [];
    const occurred = typeof d.occurred_at === "string" ? d.occurred_at : at;
    return [{ type: "listing_changed", externalListingId: productId, quantity: qty, occurredAt: occurred }];
  }
  if (topic === "PRODUCT_CHANGE") {
    const productId = parsed.data.data.product_id;
    if (typeof productId !== "string") return [];
    const status = parsed.data.data.status;
    return [
      {
        type: "listing_changed",
        externalListingId: productId,
        occurredAt: at,
        // Stock comes from inventory events (seller edits) and orders, never from a product event.
        detailsOnly: true,
        ...(status === "DELETED" || status === "PLATFORM_DEACTIVATED" || status === "SELLER_DEACTIVATED"
          ? { status: "ended" as const }
          : {}),
      },
    ];
  }
  return [];
}
