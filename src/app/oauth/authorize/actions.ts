"use server";

import { redirect } from "next/navigation";
import { logActivity } from "@/db/ops";
import { billingState, currentPlan } from "@/domain/billing";
import { hasFeature } from "@/domain/plans";
import { env } from "@/lib/env";
import { AUTHORIZE_KEYS, type AuthorizeParams, backTo, checkAuthorize } from "@/lib/mcp/authorize";
import { tokenGeneration } from "@/lib/mcp/session";
import { CODE_TTL_S, jti, nowS, signClaims } from "@/lib/mcp/tokens";
import { currentUser } from "@/lib/supabase/server";
import { firstWorkspace } from "@/lib/workspace";

/** The seller pressed Allow or Cancel on the connect page. Everything is checked again here. */
export async function decideConnection(formData: FormData): Promise<void> {
  const params: AuthorizeParams = {};
  for (const k of AUTHORIZE_KEYS) {
    const v = formData.get(k);
    if (typeof v === "string" && v) params[k] = v;
  }
  const secret = env().OAUTH_STATE_SECRET;
  const check = await checkAuthorize(secret, params);
  if (!check.ok) redirect("redirect" in check ? check.redirect : "/app");
  if (formData.get("decision") !== "allow") {
    redirect(
      backTo(check.redirectUri, {
        error: "access_denied",
        error_description: "The seller said no.",
        state: params.state,
      }),
    );
  }
  const user = await currentUser();
  const workspace = await firstWorkspace();
  if (!user || !workspace) redirect("/login");
  if (!hasFeature(currentPlan(billingState(workspace)), "assistants")) {
    redirect(
      backTo(check.redirectUri, {
        error: "access_denied",
        error_description: "Claude and ChatGPT need the Growth or Pro plan.",
        state: params.state,
      }),
    );
  }
  const code = signClaims(secret, {
    k: "code",
    cid: check.client.clientId,
    ru: check.redirectUri,
    cc: check.challenge,
    u: user.id,
    w: workspace.id,
    g: await tokenGeneration(workspace.id),
    exp: nowS() + CODE_TTL_S,
    j: jti(),
  });
  await logActivity({
    workspaceId: workspace.id,
    message: `${check.client.name} was connected to Mastore by ${user.email ?? "a team member"}. It can now manage this workspace.`,
  });
  redirect(backTo(check.redirectUri, { code, state: params.state }));
}
