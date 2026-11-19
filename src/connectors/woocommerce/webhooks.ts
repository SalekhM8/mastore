import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { PushResult } from "@/domain/channels/types";
import { normaliseStore, storeKey, type WooConfig } from "./config";
import { api, type Creds } from "./http";

/**
 * WooCommerce webhooks. Mastore creates them on the store when it connects (and removes them when the
 * seller disconnects), each with a secret only Mastore knows: an HMAC of the store's address under
 * Mastore's signing key, so it can be worked out again to check a delivery without being stored.
 *
 * Every delivery carries X-WC-Webhook-Signature, the base64 HMAC-SHA256 of the raw body with that
 * secret, and X-WC-Webhook-Source, the store's address. WooCommerce disables a webhook after five
 * failed deliveries in a row; the connect-time check turns it back on.
 */

export const TOPICS = ["order.created", "order.updated", "product.updated"] as const;

function header(headers: Readonly<Record<string, string>>, name: string): string {
  return headers[name] ?? headers[name.toLowerCase()] ?? "";
}

/** The secret Mastore gives one store's webhooks. */
export function secretFor(cfg: WooConfig, key: string): string {
  return createHmac("sha256", cfg.webhookSigningKey).update(`woocommerce-webhook:${key}`).digest("base64url");
}

/** The store a delivery says it is from, as Mastore keys it. */
export function sourceOf(headers: Readonly<Record<string, string>>): string | null {
  const store = normaliseStore(header(headers, "x-wc-webhook-source"));
  return store ? storeKey(store) : null;
}

export function topicOf(headers: Readonly<Record<string, string>>): string {
  return header(headers, "x-wc-webhook-topic").toLowerCase();
}

export function eventIdOf(headers: Readonly<Record<string, string>>): string | null {
  const hook = header(headers, "x-wc-webhook-id");
  const delivery = header(headers, "x-wc-webhook-delivery-id");
  return delivery ? `woocommerce:${sourceOf(headers) ?? "unknown"}:${hook || "0"}:${delivery}` : null;
}

export function signatureValid(cfg: WooConfig, headers: Readonly<Record<string, string>>, rawBody: string): boolean {
  const key = sourceOf(headers);
  const given = header(headers, "x-wc-webhook-signature");
  if (!key || !given) return false;
  let got: Buffer;
  try {
    got = Buffer.from(given, "base64");
  } catch {
    return false;
  }
  const expected = createHmac("sha256", secretFor(cfg, key)).update(rawBody, "utf8").digest();
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const Hook = z
  .object({
    id: z.coerce.number(),
    topic: z.string().nullish(),
    delivery_url: z.string().nullish(),
    status: z.string().nullish(),
  })
  .passthrough();

async function ours(cfg: WooConfig, creds: Creds): Promise<PushResult<z.infer<typeof Hook>[]>> {
  const out: z.infer<typeof Hook>[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await api(cfg, creds, "GET", "/webhooks", "webhook list", {
      query: { per_page: "100", page: String(page) },
    });
    if (res.kind !== "ok") return res;
    const list = Array.isArray(res.value.json) ? res.value.json : [];
    for (const raw of list) {
      const h = Hook.safeParse(raw);
      if (h.success && h.data.delivery_url === cfg.webhookUrl) out.push(h.data);
    }
    if (list.length < 100) break;
  }
  return { kind: "ok", value: out };
}

/** Creates the webhooks Mastore needs, and turns back on any WooCommerce disabled. Safe to repeat. */
export async function subscribe(cfg: WooConfig, creds: Creds): Promise<PushResult> {
  if (!cfg.webhookUrl) return { kind: "ok", value: undefined };
  const have = await ours(cfg, creds);
  if (have.kind !== "ok") return have;
  const secret = secretFor(cfg, storeKey(creds.store));
  for (const topic of TOPICS) {
    const hit = have.value.find((h) => h.topic === topic);
    if (hit && hit.status === "active") continue;
    const res = hit
      ? await api(cfg, creds, "PUT", `/webhooks/${hit.id}`, "webhook set-up", { body: { status: "active", secret } })
      : await api(cfg, creds, "POST", "/webhooks", "webhook set-up", {
          body: { name: `Mastore ${topic}`, topic, delivery_url: cfg.webhookUrl, secret, status: "active" },
        });
    if (res.kind !== "ok") return res;
  }
  return { kind: "ok", value: undefined };
}

/** Deletes Mastore's webhooks from the store, and only Mastore's. */
export async function unsubscribe(cfg: WooConfig, creds: Creds): Promise<PushResult> {
  if (!cfg.webhookUrl) return { kind: "ok", value: undefined };
  const have = await ours(cfg, creds);
  if (have.kind !== "ok") return have;
  for (const h of have.value) {
    const res = await api(cfg, creds, "DELETE", `/webhooks/${h.id}`, "webhook removal", { query: { force: "true" } });
    if (res.kind !== "ok" && !(res.kind === "terminal" && res.code === "woocommerce.not_found")) return res;
  }
  return { kind: "ok", value: undefined };
}
