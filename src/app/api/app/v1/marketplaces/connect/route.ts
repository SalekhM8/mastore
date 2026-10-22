import { CHANNELS } from "@/domain/channels/types";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { createConnectTicket, wellFormed } from "@/lib/app-connect";
import { env } from "@/lib/env";
import { canConnect } from "@/lib/launch";

/**
 * Connect or reconnect a marketplace from the app. Owner only. Body: { channel, challenge } where the
 * challenge is the SHA-256 of a secret the app keeps (src/lib/app-connect.ts). Returns the address to
 * open in the phone's sign-in browser: the connect start, with a two-minute ticket.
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
    const e = env();
    const ticket = createConnectTicket(e.OAUTH_STATE_SECRET, {
      workspaceId: ctx.workspace.id,
      userId: ctx.userId,
      channel,
      challenge,
    });
    return appJson({ url: `${e.APP_URL}/connect/${channel}/start?ticket=${encodeURIComponent(ticket)}` });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
