import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { CHANNELS, type WorkspaceId } from "@/domain/channels/types";
import { CHANNEL_LABEL, getConnector } from "@/jobs/connectors";
import { ownerOf } from "@/lib/app-api/context";
import { appReturn, verifyConnectTicket } from "@/lib/app-connect";
import { env } from "@/lib/env";
import { canConnect } from "@/lib/launch";
import { createOAuthState, STATE_COOKIE } from "@/lib/oauth-state";
import { requireOwner } from "@/lib/workspace";

/**
 * Starts a marketplace OAuth flow: signed state bound to the session, nonce in a cookie, redirect.
 *
 * Amazon can also start the flow itself (from the Selling Partner Appstore or Seller Central). It
 * then calls this URL with `amazon_callback_uri`, `amazon_state` and `selling_partner_id`; we must
 * send the seller back to that callback with Amazon's state, our state and our redirect URI.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ channel: string }> }): Promise<Response> {
  const { channel: raw } = await ctx.params;
  const channel = z.enum(CHANNELS).safeParse(raw);
  if (!channel.success) return new Response("unknown channel", { status: 404 });
  const e = env();
  // Started from the phone app: a signed ticket stands in for the web session (src/lib/app-connect.ts).
  // Ownership is checked again now; the ticket only says who asked and for which workspace.
  const ticket = request.nextUrl.searchParams.get("ticket");
  let who: { workspaceId: string; userId: string; exempt: boolean; app: boolean; challenge?: string; shop?: string };
  if (ticket) {
    const t = verifyConnectTicket(e.OAUTH_STATE_SECRET, ticket);
    const owner = t && t.channel === channel.data ? await ownerOf(t.userId, t.workspaceId) : null;
    if (!t || !owner) {
      return Response.redirect(
        appReturn({ error: "That connection link has expired. Start again from Marketplaces." }),
        302,
      );
    }
    who = {
      workspaceId: t.workspaceId,
      userId: t.userId,
      exempt: owner.exempt,
      app: true,
      challenge: t.challenge,
      ...(t.shop ? { shop: t.shop } : {}),
    };
  } else {
    const { workspace, userId, billing } = await requireOwner();
    who = { workspaceId: workspace.id, userId, exempt: billing.exempt, app: false };
  }
  const failStart: (message: string) => never = (message) => {
    if (who.app) throw Response.redirect(appReturn({ error: message }), 302);
    redirect(`/app/channels?error=${encodeURIComponent(message)}`);
  };
  try {
    return await start(request, channel.data, who, failStart);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

async function start(
  request: NextRequest,
  ch: (typeof CHANNELS)[number],
  who: { workspaceId: string; userId: string; exempt: boolean; app: boolean; challenge?: string; shop?: string },
  failStart: (message: string) => never,
): Promise<Response> {
  const channel = { data: ch };
  const workspace = { id: who.workspaceId };
  const e = env();
  if (!canConnect(channel.data, who.exempt)) failStart("That marketplace is not available yet.");
  if (channel.data === "onbuy") {
    if (who.app) failStart("OnBuy connects with keys on mastorehq.com.");
    redirect("/connect/onbuy");
  }
  const connector = getConnector(channel.data);
  if (!connector) failStart("This marketplace is not set up in Mastore yet.");
  const sp = request.nextUrl.searchParams;
  // Shopify and WooCommerce: every seller has their own store address. Asked for first (Shopify's
  // own install link brings it as `shop`), checked, and bound into the state so the callback can only
  // be for that store. From the app, the address is the one its ticket names (checked when the app
  // asked), never one added to the link.
  let shop: string | undefined;
  if (connector.shopAddress) {
    const given = who.app ? (who.shop ?? null) : sp.get("shop");
    const label = CHANNEL_LABEL[channel.data];
    if (!given) {
      if (who.app) failStart(`Connect ${label} on mastorehq.com: it needs your store's address.`);
      redirect(`/connect/${channel.data}/shop`);
    }
    const clean = connector.shopAddress(given);
    if (!clean) {
      if (who.app) failStart(`That is not a ${label} store address.`);
      redirect(
        `/connect/${channel.data}/shop?error=${encodeURIComponent(`That is not a ${label} store address. Check it and try again.`)}&shop=${encodeURIComponent(given.slice(0, 200))}`,
      );
    }
    shop = clean;
  }
  const { state, nonce } = createOAuthState(e.OAUTH_STATE_SECRET, {
    workspaceId: workspace.id,
    userId: who.userId,
    channel: channel.data,
    ...(who.app ? { app: true, challenge: who.challenge } : {}),
    ...(shop ? { shop } : {}),
  });
  const redirectUri = `${e.APP_URL}/connect/${channel.data}/callback`;
  const amazonCallback = channel.data === "amazon" ? sp.get("amazon_callback_uri") : null;
  const amazonState = sp.get("amazon_state");
  let url: URL | null;
  if (amazonCallback && amazonState) {
    const cb = new URL(amazonCallback);
    if (!/(^|\.)amazon\.(com|co\.uk|de|fr|it|es|nl|se|pl|com\.be|ie)$/.test(cb.hostname)) {
      failStart("That Amazon connection link was not valid.");
    }
    cb.searchParams.set("amazon_state", amazonState);
    cb.searchParams.set("state", state);
    cb.searchParams.set("redirect_uri", redirectUri);
    if (e.AMAZON_APP_DRAFT) cb.searchParams.set("version", "beta");
    url = cb;
  } else {
    url = (connector as NonNullable<typeof connector>).buildAuthorizeUrl({
      workspaceId: workspace.id as WorkspaceId,
      state,
      redirectUri,
      ...(shop ? { shop } : {}),
    });
  }
  if (!url) failStart("This channel does not use OAuth.");
  const res = Response.redirect(url.toString(), 302);
  const headers = new Headers(res.headers);
  headers.append("Set-Cookie", `${STATE_COOKIE}=${nonce}; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  return new Response(null, { status: 302, headers });
}
