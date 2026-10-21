"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { decideReturn as decide, OperationError } from "@/lib/operations/catalogue";
import { requireWorkspace } from "@/lib/workspace";

/** The seller's decision on a return. Restocking is a ledger event, so every channel gets the new quantity. */
export async function decideReturn(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const id = String(formData.get("id") ?? "");
  const restock = formData.get("decision") === "restock";
  if (!/^[0-9a-f-]{36}$/.test(id))
    redirect(
      `/app/returns?error=${encodeURIComponent("That return could not be found. Refresh the page and try again.")}`,
    );
  let r: Awaited<ReturnType<typeof decide>>;
  try {
    r = await decide({ workspaceId: workspace.id, userId }, id, restock);
  } catch (e) {
    if (e instanceof OperationError) redirect(`/app/returns?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  if (r.alreadyDecided) redirect("/app/returns");
  revalidatePath("/app/returns");
  redirect(`/app/returns?notice=${encodeURIComponent(restock ? "Put back on sale everywhere." : "Kept off sale.")}`);
}
