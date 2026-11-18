import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { ChannelConnector } from "@/connectors/contract";
import type { EbayConnector } from "@/connectors/ebay";
import {
  findAccountByExternalId,
  loadAccountContext,
  mergeAccountSettings,
  PENDING_CONNECTION_MINUTES,
  saveCredentials,
  savePendingConnection,
  takePendingCredentials,
  upsertConnectedAccount,
} from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import { CHANNELS, type CredentialBundle, type PushResult } from "@/domain/channels/types";
import { CHANNEL_LABEL, getConnector } from "@/jobs/connectors";
import { requestImport } from "@/jobs/import";
import { ownerOf } from "@/lib/app-api/context";
import { appReturn, claimsApp, createBinding } from "@/lib/app-connect";
import { EBAY_SESSION_COOKIE } from "@/lib/ebay-instant";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { STATE_COOKIE, verifyOAuthState } from "@/lib/oauth-state";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { currentUser } from "@/lib/supabase/server";
import { recordUsage } from "@/lib/usage";
import { wooKeysToken } from "@/lib/woocommerce-connect";
import { requireOwner } from "@/lib/workspace";

/** Long enough for work started after the response (an import, sends to marketplaces) to finish. */
export const maxDuration = 300;

/** The channel's own reason, when it gave one the seller can act on, after our sentence. */
function withReason(message: string, result: Exclude<PushResult<unknown>, { kind: "ok" }>): string {
  const reason =
    result.kind === "terminal"
      ? result.messageForSeller
      : result.kind === "rate_limited"
        ? "The marketplace is busy. Wait a minute and try again."
        : result.message;
  return `${message} ${reason}`;
}

/**
 * OAuth callback. Verifies the signed state against the session and the nonce cookie, exchanges
 * the code, asks the channel who the seller is, stores encrypted credentials, and kicks off import.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ channel: string }> }): Promise<Response> {
  const { channel: raw } = await ctx.params;
  const channel = z.enum(CHANNELS).safeParse(raw);
  if (!channel.success) return new Response("unknown channel", { status: 404 });
  // TikTok Shop's app store can start the connection itself ("Install"), so it arrives without
  // Mastore's signed state and possibly before the seller has a Mastore login. Handled separately;
  // nothing is connected until the seller confirms which workspace gets the shop.
  // Started from the app but not finishing in the browser it started in (no nonce cookie): say so to
  // the app rather than sending its sign-in browser to the web's login or TikTok's install page.
  const rawState = request.nextUrl.searchParams.get("state");
  if (claimsApp(rawState) && !appStarted(request, channel.data)) {
    return Response.redirect(
      appReturn({ error: "That sign-in didn't finish where it started. Start again from Marketplaces." }),
      302,
    );
  }
  if (channel.data === "tiktok" && !ownStateIsValid(request)) return storeInstall(request);
  // Started from the phone app (src/lib/app-connect.ts): there is no web session in its browser. Only
  // a state that verifies in full (signature, expiry, this browser's nonce cookie) can say so, and the
  // user must still own the workspace now. Everything after is the same; the outcome goes to the app.
  const appState = appStarted(request, channel.data);
  if (appState) {
    try {
      return await finish(request, channel.data, appState.workspaceId, appState.userId, appState.challenge);
    } catch (thrown) {
      if (thrown instanceof Response) return thrown;
      throw thrown;
    }
  }
  const { workspace, userId } = await requireOwner();
  return finish(request, channel.data, workspace.id, userId, null);
}

/** The verified state of a connect the app started, when the owner still owns that workspace. */
function appStarted(
  request: NextRequest,
  channel: string,
): { workspaceId: string; userId: string; challenge: string } | null {
  const state = request.nextUrl.searchParams.get("state");
  if (!state) return null;
  const v = verifyOAuthState(env().OAUTH_STATE_SECRET, state, request.cookies.get(STATE_COOKIE)?.value);
  if (!v.ok || v.state.app !== true || v.state.channel !== channel || !v.state.challenge) return null;
  return { workspaceId: v.state.workspaceId, userId: v.state.userId, challenge: v.state.challenge };
}

async function finish(
  request: NextRequest,
  ch: (typeof CHANNELS)[number],
  workspaceId: string,
  userId: string,
  /** The app's challenge when the app started this; null on the web. */
  challenge: string | null,
): Promise<Response> {
  const app = challenge !== null;
  const channel = { data: ch };
  const workspace = { id: workspaceId };
  // The app's outcome goes back to the app; the web's to its Marketplaces page.
  const fail: (message: string) => never = (message) => {
    if (app) throw Response.redirect(appReturn({ error: message }), 302);
    redirect(`/app/channels?error=${encodeURIComponent(message)}`);
  };
  if (app && !(await ownerOf(userId, workspaceId))) fail("Only the workspace owner can connect a marketplace.");
  const log = withContext({ workspaceId: workspace.id, channel: channel.data });
  const sp = request.nextUrl.searchParams;
  const label = CHANNEL_LABEL[channel.data];

  // eBay's Auth'n'Auth sign-in (instant updates) returns here without an OAuth code.
  const ebaySession = request.cookies.get(EBAY_SESSION_COOKIE)?.value;
  if (!app && channel.data === "ebay" && !sp.get("code") && ebaySession) {
    return finishEbayInstantUpdates(decodeURIComponent(ebaySession), workspace.id, log);
  }

  // WooCommerce says whether the seller approved with `success` (its key pair came separately, to
  // /api/connect/woocommerce/keys).
  if (sp.get("error") || (channel.data === "woocommerce" && sp.get("success") !== "1")) {
    log.warn({ error: sp.get("error") ?? "declined" }, "seller declined or channel returned an error");
    fail(`${label} did not complete the connection. Nothing was changed.`);
  }
  // Amazon names the code `spapi_oauth_code`; everyone else uses `code`.
  // Wix sends no code at all: the site's instance id, with a signed copy the connector checks.
  const code =
    sp.get("code") ??
    sp.get("spapi_oauth_code") ??
    (channel.data === "storefront" ? sp.get("instanceId") : null) ??
    (channel.data === "woocommerce" ? "keys" : null);
  const state = sp.get("state");
  if (!code || !state) fail(`${label} returned an incomplete response.`);
  const params: Record<string, string> = {};
  sp.forEach((v, k) => {
    params[k] = v;
  });

  const verified = verifyOAuthState(env().OAUTH_STATE_SECRET, state, request.cookies.get(STATE_COOKIE)?.value);
  if (
    !verified.ok ||
    verified.state.workspaceId !== workspace.id ||
    verified.state.userId !== userId ||
    verified.state.channel !== channel.data
  ) {
    log.warn({ reason: verified.ok ? "mismatch" : verified.reason }, "oauth state rejected");
    fail("That connection link was not valid. Start again from the Marketplaces page.");
  }

  // A store-address channel: the store that answered must be the one the seller started with.
  if (channel.data === "shopify" && (!verified.state.shop || verified.state.shop !== sp.get("shop"))) {
    log.warn({ reason: "shop_mismatch" }, "oauth state rejected");
    fail("That connection link was for a different store. Start again from the Marketplaces page.");
  }

  const connector = getConnector(channel.data);
  if (!connector) fail("This marketplace is not set up in Mastore yet.");
  const redirectUri = `${env().APP_URL}/connect/${channel.data}/callback`;
  const exchanged =
    channel.data === "woocommerce"
      ? await wooKeys(connector, verified.state.nonce)
      : await connector.exchangeAuthCode({ code, redirectUri, params });
  if (exchanged.kind !== "ok") {
    log.warn({ result: exchanged }, "code exchange failed");
    fail(withReason(`${label} rejected the authorisation.`, exchanged));
  }
  const identity = await connector.identify(exchanged.value);
  if (identity.kind !== "ok") {
    log.warn({ result: identity }, "identify failed");
    fail(withReason(`${label} signed you in, but Mastore could not confirm the account.`, identity));
  }

  // From the app: nothing is connected here. The answer is parked, and only the app that asked (its
  // verifier, its user) can claim it, once (POST /api/app/v1/marketplaces/connect/finish).
  if (challenge !== null) {
    const pending = await savePendingConnection({
      channel: channel.data,
      externalAccountId: identity.value.externalAccountId,
      displayName: identity.value.displayName,
      marketplace: identity.value.marketplace,
      bundle: exchanged.value,
      purpose: "app",
    });
    const binding = createBinding(env().OAUTH_STATE_SECRET, { token: pending, workspaceId, userId, challenge });
    const headers = new Headers({ Location: appReturn({ pending, binding }) });
    headers.append("Set-Cookie", `${STATE_COOKIE}=; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return new Response(null, { status: 302, headers });
  }
  const known = (await findAccountByExternalId(channel.data, identity.value.externalAccountId)).some(
    (a) => a.workspace_id === workspace.id,
  );
  const accountId = await upsertConnectedAccount({
    workspaceId: workspace.id,
    channel: channel.data,
    externalAccountId: identity.value.externalAccountId,
    displayName: identity.value.displayName,
    marketplace: identity.value.marketplace,
    bundle: exchanged.value,
  });
  await logActivity({
    workspaceId: workspace.id,
    channelAccountId: accountId,
    message: `${label} account ${identity.value.displayName} connected. Listings already on it are checked before they sync.`,
  });
  recordUsage({ workspaceId: workspace.id, userId }, "marketplace_connected", {
    marketplace: channel.data,
    reconnect: known,
  });
  try {
    await requestImport({ workspaceId: workspace.id, channel: channel.data, channelAccountId: accountId });
  } catch (e) {
    // The account is saved; import can be started by hand.
    log.warn({ err: e }, "could not start the import");
  }

  // A new shop goes straight to its settings: what every listing there needs is answered once, up front.
  // A reconnected one goes back to the list.
  const next = known
    ? `/app/channels?notice=${encodeURIComponent(`${label} reconnected as ${identity.value.displayName}.`)}`
    : `/app/channels/${accountId}/settings?welcome=1`;
  const headers = new Headers({ Location: next });
  headers.append("Set-Cookie", `${STATE_COOKIE}=; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  return new Response(null, { status: 302, headers });
}

/**
 * The key pair a WooCommerce site sent for this connection (parked by /api/connect/woocommerce/keys
 * under a token only this browser's state can derive), checked against the store by the connector.
 */
async function wooKeys(connector: ChannelConnector, nonce: string): Promise<PushResult<CredentialBundle>> {
  const keys = await takePendingCredentials(wooKeysToken(env().OAUTH_STATE_SECRET, nonce), "woocommerce_keys");
  if (!keys) {
    return {
      kind: "terminal",
      code: "woocommerce.no_keys",
      messageForSeller:
        "Your store did not send Mastore its key. Some security plugins block this: check yours allows requests to mastorehq.com, then try again.",
    };
  }
  return connector.refreshCredentials(keys);
}

async function finishEbayInstantUpdates(
  cookie: string,
  workspaceId: string,
  log: ReturnType<typeof withContext>,
): Promise<Response> {
  const dot = cookie.indexOf(".");
  const accountId = cookie.slice(0, dot);
  const sessionId = cookie.slice(dot + 1);
  const clear = `${EBAY_SESSION_COOKIE}=; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  const done = (message: string, ok: boolean) => {
    const h = new Headers({ Location: `/app/channels?${ok ? "notice" : "error"}=${encodeURIComponent(message)}` });
    h.append("Set-Cookie", clear);
    return new Response(null, { status: 302, headers: h });
  };
  const loaded = dot > 0 ? await loadAccountContext(accountId) : null;
  if (!loaded || loaded.row.workspace_id !== workspaceId || loaded.row.channel !== "ebay") {
    return done("That eBay approval did not match a connected account. Start again from Marketplaces.", false);
  }
  const connector = getConnector("ebay") as EbayConnector | null;
  if (!connector) return done("eBay is not configured.", false);
  const finished = await connector.finishNotificationConsent(sessionId);
  if (finished.kind !== "ok") {
    log.warn({ result: finished.kind }, "eBay instant-updates token fetch failed");
    return done("eBay did not confirm the approval for instant updates. Try again from Marketplaces.", false);
  }
  if (finished.value.userId.toLowerCase() !== loaded.row.external_account_id.toLowerCase()) {
    return done(
      `You approved eBay account ${finished.value.userId}, but this Mastore account is connected to ${loaded.row.external_account_id}. Sign in to eBay as ${loaded.row.external_account_id} and try again.`,
      false,
    );
  }
  const bundle = {
    ...loaded.context.credentials,
    extra: {
      ...(loaded.context.credentials.extra ?? {}),
      authNAuthToken: finished.value.token,
      ...(finished.value.expiresAt ? { authNAuthExpiresAt: finished.value.expiresAt } : {}),
    },
  };
  await saveCredentials({ workspaceId, channelAccountId: loaded.row.id, bundle });
  const sub = await connector.subscribeSellerEvents({ ...loaded.context, credentials: bundle });
  await mergeAccountSettings(loaded.row.id, {
    instant_updates: sub.kind === "ok",
    ...(finished.value.expiresAt ? { instant_updates_expire_at: finished.value.expiresAt } : {}),
  });
  if (sub.kind !== "ok") {
    log.warn({ result: sub.kind }, "eBay notification registration with Auth'n'Auth token failed");
    return done("eBay approved, but registering instant updates failed. Try again from Marketplaces.", false);
  }
  await logActivity({
    workspaceId,
    channelAccountId: loaded.row.id,
    message: "eBay instant updates are on. Sales and listing edits on eBay now reach Mastore within seconds.",
  });
  return done(`eBay connected as ${loaded.row.display_name}, with instant updates on.`, true);
}

function ownStateIsValid(request: NextRequest): boolean {
  const state = request.nextUrl.searchParams.get("state");
  if (!state) return false;
  return verifyOAuthState(env().OAUTH_STATE_SECRET, state, request.cookies.get(STATE_COOKIE)?.value).ok;
}

/**
 * A TikTok Shop install that began in TikTok's app store. The code is exchanged straight away (it
 * expires in minutes) and the shop waits, encrypted, as a pending connection. A signed-in seller goes
 * to the confirm page; anyone else creates a Mastore account (or signs in) first and is brought back.
 */
async function storeInstall(request: NextRequest): Promise<Response> {
  const sp = request.nextUrl.searchParams;
  const user = await currentUser();
  const log = withContext({ channel: "tiktok" });
  const back = (message: string) =>
    Response.redirect(
      new URL(`${user ? "/app/channels" : "/signup"}?error=${encodeURIComponent(message)}`, env().APP_URL),
      302,
    );
  const code = sp.get("code");
  if (sp.get("error") || !code) return back("TikTok Shop did not complete the connection. Nothing was changed.");
  const connector = getConnector("tiktok");
  if (!connector) return back("TikTok Shop is not configured.");
  const params: Record<string, string> = {};
  sp.forEach((v, k) => {
    params[k] = v;
  });
  const exchanged = await connector.exchangeAuthCode({
    code,
    redirectUri: `${env().APP_URL}/connect/tiktok/callback`,
    params,
  });
  if (exchanged.kind !== "ok") {
    log.warn({ result: exchanged.kind }, "store install code exchange failed");
    return back(withReason("TikTok Shop rejected the authorisation.", exchanged));
  }
  const identity = await connector.identify(exchanged.value);
  if (identity.kind !== "ok") {
    log.warn({ result: identity.kind }, "store install identify failed");
    return back(withReason("TikTok Shop signed you in, but Mastore could not confirm the shop.", identity));
  }
  const token = await savePendingConnection({
    channel: "tiktok",
    externalAccountId: identity.value.externalAccountId,
    displayName: identity.value.displayName,
    marketplace: identity.value.marketplace,
    bundle: exchanged.value,
  });
  const headers = new Headers({
    Location: new URL(user ? "/connect/confirm" : "/signup?connect=tiktok", env().APP_URL).toString(),
  });
  headers.append(
    "Set-Cookie",
    `${PENDING_CONNECT_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${PENDING_CONNECTION_MINUTES * 60}`,
  );
  return new Response(null, { status: 302, headers });
}
