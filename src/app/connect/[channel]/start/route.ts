import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { CHANNELS, type WorkspaceId } from "@/domain/channels/types";
import { getConnector } from "@/jobs/connectors";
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
  const { workspace, userId, billing } = await requireOwner();
  if (!canConnect(channel.data, billing.exempt)) {
    redirect(`/app/channels?error=${encodeURIComponent("That marketplace is not available yet.")}`);
  }
  if (channel.data === "onbuy") redirect("/connect/onbuy");
  const connector = getConnector(channel.data);
  if (!connector)
    redirect(`/app/channels?error=${encodeURIComponent("This marketplace is not set up in Mastore yet.")}`);
  const e = env();
  const { state, nonce } = createOAuthState(e.OAUTH_STATE_SECRET, {
    workspaceId: workspace.id,
    userId,
    channel: channel.data,
  });
  const redirectUri = `${e.APP_URL}/connect/${channel.data}/callback`;
  const sp = request.nextUrl.searchParams;
  const amazonCallback = channel.data === "amazon" ? sp.get("amazon_callback_uri") : null;
  const amazonState = sp.get("amazon_state");
  let url: URL | null;
  if (amazonCallback && amazonState) {
    const cb = new URL(amazonCallback);
    if (!/(^|\.)amazon\.(com|co\.uk|de|fr|it|es|nl|se|pl|com\.be|ie)$/.test(cb.hostname)) {
      redirect(`/app/channels?error=${encodeURIComponent("That Amazon connection link was not valid.")}`);
    }
    cb.searchParams.set("amazon_state", amazonState);
    cb.searchParams.set("state", state);
    cb.searchParams.set("redirect_uri", redirectUri);
    if (e.AMAZON_APP_DRAFT) cb.searchParams.set("version", "beta");
    url = cb;
  } else {
    url = connector.buildAuthorizeUrl({ workspaceId: workspace.id as WorkspaceId, state, redirectUri });
  }
  if (!url) redirect(`/app/channels?error=${encodeURIComponent("This channel does not use OAuth.")}`);
  const res = Response.redirect(url.toString(), 302);
  const headers = new Headers(res.headers);
  headers.append("Set-Cookie", `${STATE_COOKIE}=${nonce}; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  return new Response(null, { status: 302, headers });
}
