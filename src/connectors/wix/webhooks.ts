import { createHash, createPublicKey, verify as rsaVerify } from "node:crypto";
import type { WixConfig } from "./config";

/**
 * Wix sends each event as a signed token (a JWT, RS256) in the request body. The token's `data` is
 * a JSON string holding the event type, the site's instance id and a second JSON string with the
 * event itself. This file checks the signature with the app's public key and unwraps the layers.
 *
 * The token's own expiry is not enforced: Wix retries a failed delivery for two days and Mastore
 * may process a stored receipt later, so an honest event can arrive "expired". The signature proves
 * it came from Wix, and the event id stops it being applied twice.
 */

export interface WixEvent {
  readonly eventType: string;
  readonly instanceId: string;
  /** Stable across redeliveries of the same event. */
  readonly eventId: string;
  /** The event's own body (the innermost layer), parsed. */
  readonly data: Record<string, unknown>;
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Unwraps a token's layers without checking who signed it. Only for a body already verified. */
export function decodeEvent(rawBody: string): WixEvent | null {
  const parts = rawBody.trim().split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  let claims: Record<string, unknown> | null;
  try {
    claims = asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    return null;
  }
  const outer = asRecord(parseMaybeJson(claims?.data));
  if (!outer) return null;
  const eventType = typeof outer.eventType === "string" ? outer.eventType : "";
  const instanceId = typeof outer.instanceId === "string" ? outer.instanceId : "";
  if (!eventType || !instanceId) return null;
  const data = asRecord(parseMaybeJson(outer.data)) ?? {};
  // New-style events carry their own id. Older ones (app installed or removed, the first catalogue's
  // events) do not, so the same event is recognised by what it says, not by when it was signed.
  const own = typeof data.id === "string" && data.id ? data.id : null;
  const eventId =
    own ?? createHash("sha256").update(eventType).update(instanceId).update(JSON.stringify(data)).digest("hex");
  return { eventType, instanceId, eventId: `wix:${eventId}`, data };
}

/** True when the token was signed by Wix for this app. */
export function signatureValid(cfg: WixConfig, rawBody: string): boolean {
  if (!cfg.webhookPublicKey) return false;
  const parts = rawBody.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string };
    // Only the algorithm Wix uses. Never "none", never a shared-secret algorithm with a public key.
    if (header.alg !== "RS256") return false;
    const key = createPublicKey(cfg.webhookPublicKey.replace(/\\n/g, "\n"));
    return rsaVerify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
  } catch {
    return false;
  }
}
