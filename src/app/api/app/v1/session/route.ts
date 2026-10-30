import type { SessionResponse } from "@/contract/app-v1";
import { ownerEmail } from "@/db/ops";
import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/**
 * The phone app's first call after sign-in and on every launch: who is signed in, which workspace,
 * their role, the features to show and whether the workspace is locked. Answers for a locked
 * workspace too, so the app can show its neutral locked screen.
 */
export const GET = appRoute(
  async (_req, ctx) =>
    appJson<SessionResponse>({
      user: { id: ctx.userId, email: ctx.email },
      workspace: ctx.workspace,
      role: ctx.role,
      locked: ctx.locked,
      features: ctx.features,
      workspaces: ctx.workspaces,
      // A member is shown who to ask for owner-only things; the owner's own login is no secret to the team.
      ownerEmail: ctx.role === "owner" ? null : ((await ownerEmail(ctx.workspace.id))?.email ?? null),
    }),
  { allowLocked: true },
);

export const OPTIONS = appPreflight;
