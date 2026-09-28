import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NormalisedInbound } from "@/domain/channels/types";
import type { RawWebhookRequest, WebhookVerification } from "../contract";
import type { AmazonConfig } from "./config";
import { NotificationEnvelope, OrderChangeNotification } from "./schemas";

/**
 * Amazon delivers notifications to an SQS queue or EventBridge bus, never to a URL. A forwarder in
 * AWS posts each notification body to /api/webhooks/amazon unchanged with
 * `x-mastore-signature: hex(hmac_sha256(forwardSecret, body))`. This module verifies that
 * signature and maps ORDER_CHANGE onto the same inbound events the order poll produces.
 */

export const SIGNATURE_HEADER = "x-mastore-signature";

function lookupHeader(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const direct = headers[name];
  if (direct) return direct;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export function signBody(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** SQS deliveries may arrive wrapped in the SQS message envelope; the notification is the body. */
function unwrap(json: unknown): unknown {
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    if (typeof o.Body === "string") return safeJson(o.Body);
    if (typeof o.body === "string") return safeJson(o.body);
    if (o.detail && typeof o.detail === "object") return o.detail; // EventBridge event envelope
  }
  return json;
}

export function verifyForwarded(cfg: AmazonConfig, request: RawWebhookRequest): WebhookVerification {
  const payload = unwrap(safeJson(request.rawBody));
  const envelope = NotificationEnvelope.safeParse(payload);
  const topic = envelope.success ? envelope.data.NotificationType : "UNKNOWN";
  const externalEventId = envelope.success
    ? (envelope.data.NotificationMetadata?.NotificationId ?? `unparsed:${sha256(request.rawBody)}`)
    : `unparsed:${sha256(request.rawBody)}`;
  const invalid: WebhookVerification = { valid: false, externalEventId, topic };
  if (!cfg.forwardSecret) return invalid;
  const given = lookupHeader(request.headers, SIGNATURE_HEADER);
  if (!given) return invalid;
  const expected = signBody(cfg.forwardSecret, request.rawBody);
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return invalid;
  if (!envelope.success) return invalid;
  const order = OrderChangeNotification.safeParse(payload);
  if (order.success) {
    const n = order.data.Payload.OrderChangeNotification;
    return {
      valid: true,
      externalEventId,
      topic: "ORDER_CHANGE",
      externalAccountId: n.SellerId,
      externalOrderId: n.AmazonOrderId,
    };
  }
  return { valid: true, externalEventId, topic };
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * ORDER_CHANGE carries quantities but no prices, so a new sale is left for the ingest job to fetch
 * by order id. A cancellation needs no price and is emitted here so stock returns immediately.
 */
export function parseOrderChange(payload: unknown): readonly NormalisedInbound[] {
  const parsed = OrderChangeNotification.safeParse(unwrap(payload));
  if (!parsed.success) return [];
  const n = parsed.data.Payload.OrderChangeNotification;
  if (n.Summary.OrderStatus !== "Canceled") return [];
  const at = n.OrderChangeTrigger.TimeOfOrderChange ?? parsed.data.EventTime;
  return n.Summary.OrderItems.map((item) => ({
    type: "cancellation" as const,
    externalOrderId: n.AmazonOrderId,
    externalLineId: item.OrderItemId,
    quantity: item.Quantity,
    occurredAt: at,
  }));
}
