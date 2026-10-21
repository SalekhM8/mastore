"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { OperationError } from "@/lib/operations/catalogue";
import { applyReview, type ReviewDecision } from "@/lib/operations/review";
import { requireWorkspace } from "@/lib/workspace";

const UUID = /^[0-9a-f-]{36}$/;

/** A stock box: a whole number from 0 to 100,000, or null when it is empty or anything else. */
function wholeNumber(raw: FormDataEntryValue | null): number | null {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n <= 100000 ? n : null;
}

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
    const merge = formData.get(`decision:${i}`) !== "separate";
    // The count is only used for one product, or for items the seller says are the same.
    const used = productIds.length === 1 || merge;
    const stock = wholeNumber(formData.get(`stock:${i}`));
    if (used && stock === null) {
      // Every marketplace would be sent this number, so an empty box never means 0. Nothing is changed.
      const title = String(formData.get(`title:${i}`) ?? "").slice(0, 80);
      redirect(
        `/app/catalogue/review?error=${encodeURIComponent(
          `Enter how many you have${title ? ` for "${title}"` : ""}: a whole number, 0 or more. Nothing was changed.`,
        )}`,
      );
    }
    decisions.push({ productIds, merge, stock: stock ?? 0 });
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
    r.madeStocked
      ? `${r.madeStocked} one-off item${r.madeStocked === 1 ? " is" : "s are"} now stocked, because you have more than 1.`
      : "",
  ].filter(Boolean);
  redirect(`/app/catalogue?notice=${encodeURIComponent(parts.join(" "))}`);
}
