import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NormalisedInbound } from "@/domain/channels/types";
import type { RawWebhookRequest, WebhookVerification } from "../contract";
import type { DepopConfig } from "./config";
import { orderToInbound } from "./orders";
import { Order, Product, WebhookEnvelope } from "./schemas";

/**
 * Depop webhooks. `X-Depop-Signature` is the hex HMAC-SHA256, under the secret returned when the
 * webhook configuration was created, of `${X-Depop-Timestamp}.${raw body}`. The envelope is
 * `{id, event_type, created_at, data}`; for order events `data` is the order and `id` is stable
 * per order across event types, so the receipt id combines id, event type and created_at.
 */

const TOLERANCE_S = 300;

function lookup(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const direct = headers[name];
  if (direct) return direct;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export function sign(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verify(cfg: DepopConfig, request: RawWebhookRequest): WebhookVerification {
  const signature = lookup(request.headers, "x-depop-signature");
  const timestamp = lookup(request.headers, "x-depop-timestamp");
  let payload: unknown;
  try {
    payload = JSON.parse(request.rawBody);
  } catch {
    payload = undefined;
  }
  const env = WebhookEnvelope.safeParse(payload);
  const topic = env.success ? env.data.event_type : "UNKNOWN";
  const externalEventId = env.success
    ? `${env.data.id}:${env.data.event_type}:${env.data.created_at}`
    : `unparsed:${createHash("sha256").update(request.rawBody).digest("hex")}`;
  const invalid: WebhookVerification = { valid: false, externalEventId, topic };
  if (!cfg.webhookSecret || !signature || !timestamp || !env.success) return invalid;
  const ts = Number(timestamp);
  const nowS = Math.floor((cfg.now ? cfg.now() : new Date()).getTime() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowS - ts) > TOLERANCE_S) return invalid;
  const a = Buffer.from(signature.trim(), "utf8");
  const b = Buffer.from(sign(cfg.webhookSecret, timestamp, request.rawBody), "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return invalid;

  const data = env.data.data as Record<string, unknown> | undefined;
  const sellerId = data && typeof data.seller_id === "number" ? String(data.seller_id) : undefined;
  const purchaseId = data && typeof data.purchase_id === "string" ? data.purchase_id : undefined;
  return {
    valid: true,
    externalEventId,
    topic,
    ...(sellerId ? { externalAccountId: sellerId } : {}),
    ...(purchaseId ? { externalOrderId: purchaseId } : {}),
  };
}

/**
 * Order events carry the whole order, so sales and cancellations are emitted directly. Product
 * events become listing_changed with the live quantity and status, which is enough for the ledger
 * to follow a seller marking an item sold, deleting it or editing it on Depop.
 */
export function parseInbound(payload: unknown, topic: string): readonly NormalisedInbound[] {
  const env = WebhookEnvelope.safeParse(payload);
  if (!env.success) return [];
  if (topic.startsWith("v1:order.")) {
    const order = Order.safeParse(env.data.data);
    return order.success ? orderToInbound(order.data) : [];
  }
  if (topic === "v1:product.update" || topic === "v1:product.create") {
    const product = Product.safeParse(env.data.data);
    if (!product.success) return [];
    const p = product.data;
    const gone = p.status.startsWith("STATUS_DELETED") || p.status.includes("BANNED");
    return [
      {
        type: "listing_changed",
        externalListingId: p.sku ?? String(p.product_id),
        quantity: p.status === "STATUS_ONSALE" ? p.quantity : 0,
        status: gone ? "ended" : "active",
        occurredAt: env.data.created_at,
      },
    ];
  }
  return [];
}
