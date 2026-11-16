import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { CredentialBundle, PushResult } from "@/domain/channels/types";
import { API, INSTALLER, type WixConfig } from "./config";
import { exchange, nowOf } from "./http";

/**
 * Installing and signing in. The seller is sent to Wix's installer, picks their site and approves
 * the permissions; Wix sends them back with the site's instance id and a signed copy of it. The
 * signed copy is checked with the app secret before the id is believed, because a query string can
 * be typed by anyone.
 */

const TokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().positive().optional(),
});

const SignedPayload = z.object({ instanceId: z.string().min(1) }).passthrough();

/** Where "Connect Wix" sends the seller. Our own state rides inside the return address. */
export function installUrl(cfg: WixConfig, input: { state: string; redirectUri: string }): URL {
  const back = new URL(input.redirectUri);
  back.searchParams.set("state", input.state);
  const url = new URL(INSTALLER);
  url.searchParams.set("appId", cfg.appId);
  if (cfg.shareUrlId) url.searchParams.set("shareUrlId", cfg.shareUrlId);
  url.searchParams.set("postInstallationUrl", back.toString());
  return url;
}

/** The instance id a signed instance vouches for, or null when the signature is not Wix's. */
export function verifySignedInstance(signedInstance: string, appSecret: string): string | null {
  const dot = signedInstance.indexOf(".");
  if (dot <= 0) return null;
  let sig: Buffer;
  try {
    sig = Buffer.from(signedInstance.slice(0, dot), "base64url");
  } catch {
    return null;
  }
  const data = signedInstance.slice(dot + 1);
  const expected = createHmac("sha256", appSecret).update(data).digest();
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const parsed = SignedPayload.safeParse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
    return parsed.success ? parsed.data.instanceId : null;
  } catch {
    return null;
  }
}

/** A fresh four-hour token for one site. */
export async function mintToken(cfg: WixConfig, instanceId: string): Promise<PushResult<CredentialBundle>> {
  const res = await exchange(cfg, `${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      instance_id: instanceId,
    }),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: 60_000 };
  if (x.status >= 500) return { kind: "retryable", message: `Wix token service returned ${x.status}` };
  // Wix refuses a token for a site that has removed the app (or an instance it never issued).
  if (x.status >= 400) {
    return {
      kind: "auth_revoked",
      message: "Wix would not sign Mastore in to this site. Mastore may have been removed from it.",
    };
  }
  const parsed = TokenResponse.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "wix.token.shape",
      messageForSeller: "Wix returned an unexpected sign-in response.",
    };
  }
  const ttl = parsed.data.expires_in ?? 14_400;
  return {
    kind: "ok",
    value: {
      accessToken: parsed.data.access_token,
      expiresAt: new Date(nowOf(cfg).getTime() + ttl * 1000).toISOString(),
      scopes: [],
      extra: { instanceId },
    },
  };
}
