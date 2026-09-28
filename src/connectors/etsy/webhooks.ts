import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { RawWebhookRequest, WebhookVerification } from "../contract";
import type { EtsyConfig } from "./config";
import { WebhookPayload } from "./schemas";

/**
 * Etsy webhooks (order.paid, order.canceled, order.shipped, order.delivered). Subscriptions are
 * configured in Etsy's webhook portal, not by API. Each delivery carries `webhook-id`,
 * `webhook-timestamp` and `webhook-signature`; the signature is base64(HMAC-SHA256(secret,
 * `${id}.${timestamp}.${body}`)) with the secret being the base64-decoded part after `whsec_`.
 * The payload names the shop and a resource URL for the receipt; the ingest job fetches it.
 */

const TOLERANCE_S = 300;

function lookup(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const direct = headers[name];
  if (direct) return direct;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export function secretBytes(secret: string): Buffer {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  return Buffer.from(raw, "base64");
}

export function sign(secret: string, id: string, timestamp: string, body: string): string {
  return createHmac("sha256", secretBytes(secret)).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/** Receipt id from the payload's resource URL (`…/shops/{shop}/receipts/{receipt}`). */
export function receiptIdFrom(resourceUrl: string | undefined): string | undefined {
  const m = resourceUrl?.match(/\/receipts\/(\d+)/);
  return m?.[1];
}

export function verify(cfg: EtsyConfig, request: RawWebhookRequest): WebhookVerification {
  const id = lookup(request.headers, "webhook-id");
  const timestamp = lookup(request.headers, "webhook-timestamp");
  const signatureHeader = lookup(request.headers, "webhook-signature");
  let payload: unknown;
  try {
    payload = JSON.parse(request.rawBody);
  } catch {
    payload = undefined;
  }
  const parsed = WebhookPayload.safeParse(payload);
  const topic = parsed.success ? parsed.data.event_type : "UNKNOWN";
  const externalEventId = id ?? `unparsed:${createHash("sha256").update(request.rawBody).digest("hex")}`;
  const invalid: WebhookVerification = { valid: false, externalEventId, topic };
  if (!cfg.webhookSecret || !id || !timestamp || !signatureHeader || !parsed.success) return invalid;

  const ts = Number(timestamp);
  const nowS = Math.floor((cfg.now ? cfg.now() : new Date()).getTime() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowS - ts) > TOLERANCE_S) return invalid;

  const expected = Buffer.from(sign(cfg.webhookSecret, id, timestamp, request.rawBody), "utf8");
  // The header may carry several space-separated entries, each optionally prefixed "v1,".
  const ok = signatureHeader.split(/\s+/).some((entry) => {
    const sig = Buffer.from(entry.includes(",") ? (entry.split(",")[1] ?? "") : entry, "utf8");
    return sig.length === expected.length && timingSafeEqual(sig, expected);
  });
  if (!ok) return invalid;

  const receiptId = receiptIdFrom(parsed.data.resource_url);
  return {
    valid: true,
    externalEventId,
    topic,
    externalAccountId: String(parsed.data.shop_id),
    ...(receiptId ? { externalOrderId: receiptId } : {}),
  };
}
