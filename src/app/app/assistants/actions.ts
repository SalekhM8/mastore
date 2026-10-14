"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logActivity } from "@/db/ops";
import { revokeAllConnectorTokens } from "@/lib/mcp/session";
import { requireWorkspace } from "@/lib/workspace";

/** Disconnect every AI assistant from this workspace at once. They can be connected again. */
export async function disconnectAssistants(): Promise<void> {
  const { workspace, email } = await requireWorkspace({ gate: false });
  await revokeAllConnectorTokens(workspace.id);
  await logActivity({
    workspaceId: workspace.id,
    message: `AI assistants disconnected by ${email ?? "a team member"}. They need to connect again to use Mastore.`,
  });
  revalidatePath("/app/assistants");
  redirect(`/app/assistants?notice=${encodeURIComponent("Every AI assistant is disconnected.")}`);
}
