import { CHANNELS } from "@/domain/channels/types";
import { CHANNEL_LABEL, getConnector } from "@/jobs/connectors";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { createConnectTicket, wellFormed } from "@/lib/app-connect";
import { env } from "@/lib/env";
import { canConnect } from "@/lib/launch";

/**
 * Connect or reconnect a marketplace from the app. Owner only. Body: { channel, challenge, shop? } where
 * the challenge is the SHA-256 of a secret the app keeps (src/lib/app-connect.ts). Returns the address to
 * open in the phone's sign-in browser: the connect start, with a two-minute ticket.
 *
 * Shopify and WooCommerce also need the store's address (`shop`), checked here by the connector's own
 * rule, as the web's connect start checks it, and bound into the ticket.
 */
export const POST = appRoute(
  async (req, ctx) => {
    const b = await body(req);
    const channel = b?.channel;
    const challenge = b?.challenge;
    if (!wellFormed(challenge)) return appError("invalid");
    if (typeof channel !== "string" || !(CHANNELS as readonly string[]).includes(channel) || channel === "onbuy")
      return appError("invalid");
    if (!canConnect(channel as (typeof CHANNELS)[number], ctx.exempt))
      return appError("invalid", "That marketplace is not available yet.");
    const ch = channel as (typeof CHANNELS)[number];
    let shop: string | undefined;
    const connector = getConnector(ch);
    if (connector?.shopAddress) {
      const label = CHANNEL_LABEL[ch];
      const given = typeof b?.shop === "string" ? b.shop.trim() : "";
      // Only an app from before store addresses sends none.
      if (!given)
        return appError("invalid", `Update the Mastore app to connect ${label} here, or connect it on mastorehq.com.`);
      const clean = given.length <= 200 ? connector.shopAddress(given) : null;
      if (!clean) return appError("invalid", `That is not a ${label} store address. Check it and try again.`);
      shop = clean;
    }
    const e = env();
    const ticket = createConnectTicket(e.OAUTH_STATE_SECRET, {
      workspaceId: ctx.workspace.id,
      userId: ctx.userId,
      channel,
      challenge,
      ...(shop ? { shop } : {}),
    });
    return appJson({ url: `${e.APP_URL}/connect/${channel}/start?ticket=${encodeURIComponent(ticket)}` });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
