import { claimPendingConnection, findAccountByExternalId, findPendingConnection } from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { requestImport } from "@/jobs/import";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { verifyBinding, wellFormed } from "@/lib/app-connect";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";

/** Long enough for work started after the response (an import, sends to marketplaces) to finish. */
export const maxDuration = 300;

/**
 * Finishes a connect the app started (src/lib/app-connect.ts): the only place one is ever connected.
 * Owner only. Body: { pending, binding, verifier }. The binding must name this user and workspace, the
 * pending token and the hash of this verifier; the pending connection is claimed once.
 */
export const POST = appRoute(
  async (req, ctx) => {
    const b = await body(req);
    const pending = b?.pending;
    const binding = b?.binding;
    const verifier = b?.verifier;
    const refused = "That connection can't be finished from here. Start again from Marketplaces.";
    if (typeof pending !== "string" || typeof binding !== "string" || !wellFormed(verifier) || pending.length > 200)
      return appError("invalid", refused);
    const ok = verifyBinding(env().OAUTH_STATE_SECRET, binding, {
      token: pending,
      verifier,
      userId: ctx.userId,
      workspaceId: ctx.workspace.id,
    });
    const waiting = ok ? await findPendingConnection(pending, "app") : null;
    if (!ok || !waiting) return appError("invalid", refused);
    const label = CHANNEL_LABEL[waiting.channel];
    const known = (await findAccountByExternalId(waiting.channel, waiting.externalAccountId)).some(
      (a) => a.workspace_id === ctx.workspace.id,
    );
    const claimed = await claimPendingConnection(pending, ctx.workspace.id, "app");
    if (!claimed) return appError("invalid", refused);
    await logActivity({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.userId,
      channelAccountId: claimed.accountId,
      message: `${label} account ${waiting.displayName} connected. Listings already on it are checked before they sync.`,
    });
    try {
      await requestImport({
        workspaceId: ctx.workspace.id,
        channel: waiting.channel,
        channelAccountId: claimed.accountId,
      });
    } catch (e) {
      // The account is saved; import can be started by hand.
      withContext({ workspaceId: ctx.workspace.id, channel: waiting.channel }).warn(
        { err: e },
        "could not start the import",
      );
    }
    return appJson({
      notice: known
        ? `${label} reconnected as ${waiting.displayName}.`
        : `${label} is connected. Two minutes in its settings and every product is ready to publish.`,
      accountId: claimed.accountId,
      isNew: !known,
    });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
