import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { setSyncEnabled, syncSwitchMessage } from "@/lib/operations/channels";

/** The sync switch. Owner only, as on the web. Body: { enabled }. */
export const POST = appRoute<{ id: string }>(
  async (req, ctx, { id }) => {
    if (!isId(id)) return appError("not_found");
    const enabled = (await body(req))?.enabled;
    if (typeof enabled !== "boolean") return appError("invalid");
    return act(ctx, async (actor) => {
      await setSyncEnabled(actor, id, enabled);
      return syncSwitchMessage(enabled);
    });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
