import { createHmac, timingSafeEqual } from "node:crypto";
import type { PushResult } from "@/domain/channels/types";
import type { ShopifyConfig } from "./config";
import { graphql, type UserError, userErrorResult } from "./http";

/**
 * Shopify signs every webhook: X-Shopify-Hmac-Sha256 is the base64 HMAC-SHA256 of the raw body with
 * the app's client secret. The store is named in X-Shopify-Shop-Domain and the topic in
 * X-Shopify-Topic. X-Shopify-Event-Id is the same for every delivery of one event; the topic is
 * added to it so two topics an action raises together are never taken for one.
 *
 * The three privacy topics (customers/data_request, customers/redact, shop/redact) are not
 * subscribed here: Shopify only takes them from the app's configuration (see README.md).
 */

/** Per-store subscriptions Mastore makes when a store connects. Stock events are left out on purpose. */
export const TOPICS = [
  "ORDERS_CREATE",
  "ORDERS_CANCELLED",
  "REFUNDS_CREATE",
  "PRODUCTS_UPDATE",
  "APP_UNINSTALLED",
] as const;

export const PRIVACY_TOPICS = new Set(["customers/data_request", "customers/redact", "shop/redact"]);

function header(headers: Readonly<Record<string, string>>, name: string): string {
  return headers[name] ?? headers[name.toLowerCase()] ?? "";
}

export function signatureValid(apiSecret: string, headers: Readonly<Record<string, string>>, rawBody: string): boolean {
  const given = header(headers, "x-shopify-hmac-sha256");
  if (!given) return false;
  let got: Buffer;
  try {
    got = Buffer.from(given, "base64");
  } catch {
    return false;
  }
  const expected = createHmac("sha256", apiSecret).update(rawBody, "utf8").digest();
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * A webhook body. Shopify's webhook JSON carries ids as bare numbers, and an id past 2^53 would lose
 * digits in JSON.parse (Shopify's own samples have such ids), so any bare integer of 16 digits or more
 * is read as a string. Text inside strings (a buyer's note, a title) is never touched.
 */
export function parseJson(raw: string): unknown {
  let out = "";
  let from = 0;
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let j = i + 1;
      while (j < raw.length && /[0-9.eE+-]/.test(raw.charAt(j))) j++;
      const token = raw.slice(i, j);
      if (/^-?\d{16,}$/.test(token)) {
        out += `${raw.slice(from, i)}"${token}"`;
        from = j;
      }
      i = j - 1;
    }
  }
  return JSON.parse(out + raw.slice(from));
}

export function topicOf(headers: Readonly<Record<string, string>>): string {
  return header(headers, "x-shopify-topic").toLowerCase();
}

export function shopOf(headers: Readonly<Record<string, string>>): string {
  return header(headers, "x-shopify-shop-domain").toLowerCase();
}

/** The receipt's once-only id: the event's own id with its topic, else the delivery's id. */
export function eventIdOf(headers: Readonly<Record<string, string>>): string | null {
  const topic = topicOf(headers) || "unknown";
  const event = header(headers, "x-shopify-event-id");
  if (event) return `shopify:${topic}:${event}`;
  const delivery = header(headers, "x-shopify-webhook-id");
  return delivery ? `shopify:${topic}:${delivery}` : null;
}

const LIST = `query Subs { webhookSubscriptions(first: 100) { nodes { id topic uri } } }`;

interface Sub {
  id: string;
  topic: string;
  uri?: string | null;
}

async function existing(cfg: ShopifyConfig, shop: string, token: string): Promise<PushResult<Sub[]>> {
  const res = await graphql<{ webhookSubscriptions?: { nodes?: Sub[] } }>(cfg, shop, token, LIST, {}, "webhook list");
  if (res.kind !== "ok") return res;
  return { kind: "ok", value: res.value.webhookSubscriptions?.nodes ?? [] };
}

/** Subscribes the store to every topic in TOPICS that is not already pointed at Mastore. Safe to repeat. */
export async function subscribe(cfg: ShopifyConfig, shop: string, token: string): Promise<PushResult> {
  if (!cfg.webhookUrl) return { kind: "ok", value: undefined };
  const have = await existing(cfg, shop, token);
  if (have.kind !== "ok") return have;
  for (const topic of TOPICS) {
    if (have.value.some((s) => s.topic === topic && s.uri === cfg.webhookUrl)) continue;
    const res = await graphql<{ webhookSubscriptionCreate?: { userErrors?: UserError[] } }>(
      cfg,
      shop,
      token,
      `mutation Sub($topic: WebhookSubscriptionTopic!, $uri: String!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri }) { userErrors { field message } }
      }`,
      { topic, uri: cfg.webhookUrl },
      "webhook set-up",
    );
    if (res.kind !== "ok") return res;
    const errs = res.value.webhookSubscriptionCreate?.userErrors ?? [];
    // "Address for this topic has already been taken": another run made it a moment ago.
    if (errs.length > 0 && !errs.every((e) => /already been taken/i.test(e.message))) {
      return userErrorResult(errs, "webhook set-up");
    }
  }
  return { kind: "ok", value: undefined };
}

/** Removes Mastore's subscriptions from the store, and only Mastore's. */
export async function unsubscribe(cfg: ShopifyConfig, shop: string, token: string): Promise<PushResult> {
  if (!cfg.webhookUrl) return { kind: "ok", value: undefined };
  const have = await existing(cfg, shop, token);
  if (have.kind !== "ok") return have;
  for (const s of have.value.filter((x) => x.uri === cfg.webhookUrl)) {
    const res = await graphql(
      cfg,
      shop,
      token,
      `mutation Unsub($id: ID!) { webhookSubscriptionDelete(id: $id) { userErrors { field message } } }`,
      { id: s.id },
      "webhook removal",
    );
    if (res.kind !== "ok") return res;
  }
  return { kind: "ok", value: undefined };
}
