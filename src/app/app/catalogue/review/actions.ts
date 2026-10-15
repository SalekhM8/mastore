"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { OperationError } from "@/lib/operations/catalogue";
import { applyReview, type ReviewDecision } from "@/lib/operations/review";
import { requireWorkspace } from "@/lib/workspace";

const UUID = /^[0-9a-f-]{36}$/;

/** "Confirm and start syncing" on the import check. */
export async function confirmReview(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const decisions: ReviewDecision[] = [];
  for (const [key, raw] of formData.entries()) {
    const m = /^members:(\d+)$/.exec(key);
    if (!m) continue;
    const i = m[1];
    const productIds = String(raw)
      .split(",")
      .filter((id) => UUID.test(id));
    if (productIds.length === 0) continue;
    const stock = Number(formData.get(`stock:${i}`));
    decisions.push({
      productIds,
      merge: formData.get(`decision:${i}`) !== "separate",
      stock: Number.isFinite(stock) && stock >= 0 ? stock : 0,
    });
  }
  let r: Awaited<ReturnType<typeof applyReview>>;
  try {
    r = await applyReview({ workspaceId: workspace.id, userId }, decisions);
  } catch (e) {
    if (e instanceof OperationError) redirect(`/app/catalogue/review?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/app/catalogue");
  revalidatePath("/app/channels");
  const parts = [
    `Mastore now keeps ${r.syncing} more listing${r.syncing === 1 ? "" : "s"} in sync.`,
    r.merged ? `${r.merged} item${r.merged === 1 ? " is" : "s are"} now one product across marketplaces.` : "",
  ].filter(Boolean);
  redirect(`/app/catalogue?notice=${encodeURIComponent(parts.join(" "))}`);
}
