import { z } from "zod";
import type { CredentialBundle, PushResult } from "@/domain/channels/types";
import { normaliseStore, type WooConfig } from "./config";
import { raw } from "./http";

/**
 * Connecting a store: WooCommerce's own app approval. The seller is sent to
 * `<store>/wc-auth/v1/authorize`; when they approve, their site POSTs a new REST key pair to
 * Mastore's keys address (server to server, with `user_id` set to our signed state), then sends the
 * seller back to the return address with `success=1`. The key pair is parked, encrypted, until that
 * return, which only the browser that started the connection can complete.
 */

export const KeysPayload = z.object({
  key_id: z.union([z.number(), z.string()]).transform((v) => String(v)),
  user_id: z.union([z.number(), z.string()]).transform((v) => String(v)),
  consumer_key: z.string().regex(/^ck_[A-Za-z0-9]+$/),
  consumer_secret: z.string().regex(/^cs_[A-Za-z0-9]+$/),
  key_permissions: z.string(),
});

/** Where "Connect WooCommerce" sends the seller. Our state rides in both `user_id` and the return address. */
export function authorizeUrl(cfg: WooConfig, input: { store: string; state: string; redirectUri: string }): URL {
  const back = new URL(input.redirectUri);
  back.searchParams.set("state", input.state);
  const url = new URL(`${input.store}/wc-auth/v1/authorize`);
  url.searchParams.set("app_name", cfg.appName);
  url.searchParams.set("scope", "read_write");
  url.searchParams.set("user_id", input.state);
  url.searchParams.set("return_url", back.toString());
  url.searchParams.set("callback_url", cfg.keysCallbackUrl);
  return url;
}

/** The key pair as Mastore keeps it, before the store's address has been settled. */
export function bundleFromKeys(keys: z.infer<typeof KeysPayload>, store: string): CredentialBundle {
  return {
    accessToken: keys.consumer_key,
    scopes: [keys.key_permissions],
    extra: { consumerSecret: keys.consumer_secret, store, keyId: keys.key_id },
  };
}

function bareHost(store: string): string {
  return new URL(store).hostname.replace(/^www\./, "");
}

const SiteIndex = z
  .object({ name: z.string().nullish(), home: z.string().nullish(), url: z.string().nullish() })
  .passthrough();

/**
 * Settles the store's address on the one WordPress calls itself (its "home" address, which is also
 * what its webhooks say they come from), so www and non-www, or a trailing folder, never split one
 * store in two. Also notes the site's name. A key pair without write access is refused.
 */
export async function settle(cfg: WooConfig, bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
  const typed = bundle.extra?.store;
  if (!typed || !bundle.extra?.consumerSecret) {
    return {
      kind: "auth_revoked",
      message: "Mastore has no key for this WooCommerce store. Reconnect it from Marketplaces.",
    };
  }
  if (!bundle.scopes.some((s) => s === "read_write" || s === "write")) {
    return {
      kind: "terminal",
      code: "woocommerce.read_only",
      messageForSeller: "Your store gave Mastore read-only access. Connect again and approve read and write access.",
    };
  }
  if (bundle.extra.settled === "1") return { kind: "ok", value: bundle };
  let store = typed;
  let name = "";
  for (const url of [`${typed}/wp-json/`, `${typed}/?rest_route=/`]) {
    const res = await raw(cfg, url, { method: "GET", headers: { Accept: "application/json" } });
    if (res.kind !== "ok") {
      if (res.kind === "terminal") return res;
      continue;
    }
    const idx = SiteIndex.safeParse(res.value.json);
    if (res.value.status >= 200 && res.value.status < 300 && idx.success) {
      const home = normaliseStore(idx.data.home ?? idx.data.url ?? "");
      // Only the same site under another spelling: the key pair is never sent to a different host.
      if (home && bareHost(home) === bareHost(typed)) store = home;
      name = idx.data.name?.trim() ?? "";
      break;
    }
  }
  return {
    kind: "ok",
    value: { ...bundle, extra: { ...bundle.extra, store, ...(name ? { name } : {}), settled: "1" } },
  };
}
