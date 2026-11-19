import { bundleFromKeys, KeysPayload } from "@/connectors/woocommerce";
import { storeKey } from "@/connectors/woocommerce/config";
import { savePendingConnection } from "@/db/channel-accounts";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { readSignedState } from "@/lib/oauth-state";
import { wooKeysToken } from "@/lib/woocommerce-connect";

/**
 * Where a WooCommerce site POSTs the REST key pair its owner just approved for Mastore (the
 * `callback_url` of /wc-auth/v1/authorize). Server to server: no session, no cookie. `user_id` is the
 * signed connect state Mastore sent; only a state Mastore signed, for WooCommerce and for a store,
 * within its ten minutes, is accepted. The keys are parked encrypted for the seller's browser, which
 * completes the connection at /connect/woocommerce/callback with the full state check. Nothing is
 * connected here, and nothing here calls the store back (it is still busy sending this).
 */
export async function POST(request: Request): Promise<Response> {
  const log = withContext({ channel: "woocommerce" });
  const text = await request.text();
  if (text.length > 10_000) return new Response("payload too large", { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return new Response("bad request", { status: 400 });
  }
  const keys = KeysPayload.safeParse(json);
  if (!keys.success) return new Response("bad request", { status: 400 });
  const secret = env().OAUTH_STATE_SECRET;
  const state = readSignedState(secret, keys.data.user_id);
  if (state?.channel !== "woocommerce" || !state.shop) {
    log.warn("woocommerce keys with an invalid state refused");
    return new Response("unauthorised", { status: 401 });
  }
  try {
    await savePendingConnection({
      channel: "woocommerce",
      externalAccountId: storeKey(state.shop),
      displayName: new URL(state.shop).hostname,
      marketplace: "WOOCOMMERCE",
      bundle: bundleFromKeys(keys.data, state.shop),
      purpose: "woocommerce_keys",
      token: wooKeysToken(secret, state.nonce),
    });
  } catch (e) {
    log.error({ err: e }, "could not park woocommerce keys");
    return new Response("try again", { status: 503 });
  }
  return Response.json({ ok: true }, { status: 200 });
}
