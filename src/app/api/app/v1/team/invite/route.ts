import type { ActionResponse } from "@/contract/app-v1";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ownerOfCtx } from "@/lib/app-api/team";
import { inviteOp } from "@/lib/operations/account";

/** Invite by email, or send a waiting invite again. Owner only. Body: { email, resend? }. Words name no plan. */
export const POST = appRoute(
  async (req, ctx) => {
    const b = await body(req);
    const r = await inviteOp(ownerOfCtx(ctx), ctx.billing, b?.email, b?.resend === true);
    if (r.kind === "invalid_email") return appError("invalid", "Enter a valid email address.");
    if (r.kind === "no_team") return appError("invalid", "Inviting isn't open for this workspace.");
    if (r.kind === "already_member") return appError("invalid", `${r.email} is already in this workspace.`);
    if (r.kind === "full")
      return appError("invalid", `All ${r.seats} logins are taken or invited. Remove someone first.`);
    if (!r.emailed)
      return appError("invalid", `The invite is saved, but the email did not send. Try "Send again" in a minute.`);
    return appJson<ActionResponse>({ notice: `Invite sent to ${r.email}. The link works for ${r.days} days.` });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
