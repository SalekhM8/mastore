"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { applyLedgerEvent } from "@/db/ledger";
import { logActivity } from "@/db/ops";
import { decideReturnRequest, getReturnRequest } from "@/db/returns";
import { requestPushesOrRun } from "@/jobs/push";
import { requireWorkspace } from "@/lib/workspace";

/** The seller's decision on a return. Restocking is a ledger event, so every channel gets the new quantity. */
export async function decideReturn(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const id = String(formData.get("id") ?? "");
  const restock = formData.get("decision") === "restock";
  const r = /^[0-9a-f-]{36}$/.test(id) ? await getReturnRequest(id) : null;
  if (!r || r.workspace_id !== workspace.id) redirect("/app/returns?error=Not+found");
  if (r.status !== "pending") redirect("/app/returns");
  let seq: number | undefined;
  if (restock && r.sku_id) {
    const result = await applyLedgerEvent({
      workspaceId: workspace.id,
      skuId: r.sku_id,
      kind: "return",
      quantityDelta: r.quantity,
      idempotencyKey: `return-decision:${r.id}`,
      actor: `user:${userId}`,
      // No source account: the channel the item came back from needs the new quantity too.
      metadata: { return_request_id: r.id, external_order_id: r.external_order_id },
    });
    seq = Number(result.event_seq);
    await requestPushesOrRun(result.job_ids);
  }
  await decideReturnRequest({
    id: r.id,
    status: restock ? "restocked" : "not_restocked",
    userId,
    ...(seq ? { ledgerEventSeq: seq } : {}),
  });
  await logActivity({
    workspaceId: workspace.id,
    skuId: r.sku_id,
    message: restock
      ? `Return on order ${r.external_order_id}: ${r.quantity} put back on sale on every channel.`
      : `Return on order ${r.external_order_id}: not put back on sale.`,
  });
  revalidatePath("/app/returns");
  redirect(`/app/returns?notice=${encodeURIComponent(restock ? "Put back on sale everywhere." : "Kept off sale.")}`);
}
