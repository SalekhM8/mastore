import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NormalisedInbound, PushResult } from "@/domain/channels/types";
import type { RawWebhookRequest, WebhookVerification } from "../contract";
import { appToken } from "./auth";
import type { AmazonConfig } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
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
  const at = n.OrderChangeTrigger.TimeOfOrderChange ?? parsed.data.EventTime;
  if (n.Summary.OrderStatus !== "Canceled") {
    // A buyer's cancellation request arrives before Amazon decides: say so at once.
    return n.Summary.OrderItems.filter((item) => item.IsBuyerRequestedCancel).map((item) => ({
      type: "cancel_requested" as const,
      externalOrderId: n.AmazonOrderId,
      externalLineId: item.OrderItemId,
      occurredAt: at,
    }));
  }
  return n.Summary.OrderItems.map((item) => ({
    type: "cancellation" as const,
    externalOrderId: n.AmazonOrderId,
    externalLineId: item.OrderItemId,
    quantity: item.Quantity,
    occurredAt: at,
  }));
}

/**
 * Notifications API: where Amazon sends (the SQS queue, registered once per app with a grantless
 * token) and what each seller is subscribed to (per seller, with their own token). Only ORDER_CHANGE:
 * LISTINGS_ITEM_MFN_QUANTITY_CHANGE also fires for Amazon's own sales and cancellations, minutes before
 * the order says so, and following it would count a sale twice. See infra/amazon-forwarder/README.md.
 */
export const SUBSCRIBED_TYPES = ["ORDER_CHANGE"] as const;

/** Registers the SQS queue as this app's destination, or returns the one already registered. */
export async function ensureDestination(cfg: AmazonConfig, sqsArn: string): Promise<PushResult<string>> {
  const t = await appToken(cfg);
  if (t.kind !== "ok") return t;
  const list = await exchange(cfg, apiUrl(cfg, "/notifications/v1/destinations"), {
    method: "GET",
    headers: apiHeaders(t.value.token),
  });
  if (list.kind !== "ok") return list;
  if (list.value.status >= 200 && list.value.status < 300) {
    const found = (
      (list.value.json as { payload?: { destinationId: string; resource?: { sqs?: { arn?: string } } }[] }).payload ??
      []
    ).find((d) => d.resource?.sqs?.arn === sqsArn);
    if (found) return { kind: "ok", value: found.destinationId };
  }
  const res = await exchange(cfg, apiUrl(cfg, "/notifications/v1/destinations"), {
    method: "POST",
    headers: apiHeaders(t.value.token),
    body: JSON.stringify({ name: "mastore-amazon-notifications", resourceSpecification: { sqs: { arn: sqsArn } } }),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "notification destination");
  const id = (res.value.json as { payload?: { destinationId?: string } }).payload?.destinationId;
  return id
    ? { kind: "ok", value: id }
    : { kind: "terminal", code: "amazon.destination.shape", messageForSeller: "Amazon returned no destination id." };
}

/** Subscribes one seller to each type. Already subscribed is success. */
export async function subscribeSeller(
  cfg: AmazonConfig,
  sellerToken: string,
  destinationId: string,
): Promise<PushResult> {
  for (const type of SUBSCRIBED_TYPES) {
    const res = await exchange(cfg, apiUrl(cfg, `/notifications/v1/subscriptions/${type}`), {
      method: "POST",
      headers: apiHeaders(sellerToken),
      body: JSON.stringify({
        payloadVersion: "1.0",
        destinationId,
        // ORDER_CHANGE needs a filter: every status change (new, cancelled, shipped) and buyer requests
        // (a cancellation asked for before Amazon has processed it). Amazon rejects a marketplace filter here.
        processingDirective: {
          eventFilter: {
            eventFilterType: "ORDER_CHANGE",
            orderChangeTypes: ["OrderStatusChange", "BuyerRequestedChange"],
          },
        },
      }),
    });
    if (res.kind !== "ok") return res;
    // 409: a subscription for this seller and type already exists.
    if (res.value.status === 409) continue;
    if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, `${type} subscription`);
  }
  return { kind: "ok", value: undefined };
}
