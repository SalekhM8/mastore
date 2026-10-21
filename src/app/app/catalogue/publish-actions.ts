"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createPendingListing } from "@/db/catalogue";
import { logActivity } from "@/db/ops";
import { enqueueListingCreateJob } from "@/db/push-jobs";
import { draftFor, planProduct } from "@/jobs/listing-plan";
import { requestPushesOrRun } from "@/jobs/push";
import { type ChannelAnswers, OperationError, publish } from "@/lib/operations/catalogue";
import { requireWorkspace } from "@/lib/workspace";

/**
 * One form for every channel. Saves each channel's category and answers, then publishes to every
 * ticked channel that is ready. Channels that are not ready are reported, not half-published.
 */
export async function publishEverywhere(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const productId = String(formData.get("productId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(productId))
    redirect("/app/catalogue?error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  const back = `/app/catalogue/${productId}`;
  const intent = String(formData.get("intent") ?? "publish");

  // The seller's category picks and answers, per account.
  const answers = new Map<string, ChannelAnswers>();
  for (const [key, raw] of formData.entries()) {
    const value = String(raw).trim();
    const cat = /^cat:([0-9a-f-]{36})$/.exec(key);
    const val = /^val:([0-9a-f-]{36}):(.+)$/.exec(key);
    if (cat?.[1] && value) {
      const sep = value.indexOf("|");
      const entry = answers.get(cat[1]) ?? { values: {} };
      entry.category = { id: value.slice(0, sep), name: value.slice(sep + 1) };
      answers.set(cat[1], entry);
    } else if (val?.[1] && val[2] && value) {
      const entry = answers.get(val[1]) ?? { values: {} };
      entry.values[val[2]] = value;
      answers.set(val[1], entry);
    }
  }
  const chosen = formData
    .getAll("publish")
    .map(String)
    .filter((id) => /^[0-9a-f-]{36}$/.test(id));
  const ticked = intent === "publish" ? new Set(chosen) : new Set<string>();
  let r: Awaited<ReturnType<typeof publish>>;
  try {
    r = await publish({ workspaceId: workspace.id, userId }, productId, ticked, answers);
  } catch (e) {
    if (e instanceof OperationError) redirect(`/app/catalogue?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath(back);
  // A category change re-plans in place: the seller's ticks come back and the page stays on Sell on.
  const keep = chosen.length ? `keep=${chosen.join(",")}&` : "";
  if (intent === "replan") redirect(`${back}?${keep}r=${Date.now()}#sell-on`);
  if (intent === "save") redirect(`${back}?${keep}saved=1#sell-on`);
  const notice = r.sent.length ? `Publishing to ${r.sent.join(", ")}.` : "Nothing was published.";
  redirect(
    `${back}?${r.blocked.length ? `error=${encodeURIComponent(`${notice} Not ready: ${r.blocked.join(" ")}`)}` : `notice=${encodeURIComponent(notice)}`}`,
  );
}

/** Bulk: publish every ticked product/shop pair that is ready. Pairs are "productId:accountId". */
export async function publishMany(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const pairs = formData
    .getAll("pairs")
    .map(String)
    .map((v) => v.split(":"))
    .filter(
      (x): x is [string, string] =>
        x.length === 2 && /^[0-9a-f-]{36}$/.test(x[0] ?? "") && /^[0-9a-f-]{36}$/.test(x[1] ?? ""),
    );
  const byProduct = new Map<string, Set<string>>();
  for (const [pid, aid] of pairs) byProduct.set(pid, (byProduct.get(pid) ?? new Set()).add(aid));
  const jobIds: string[] = [];
  let count = 0;
  for (const [productId, accounts] of byProduct) {
    const planned = await planProduct(workspace.id, productId);
    if (!planned) continue;
    for (const plan of planned.plans) {
      if (!accounts.has(plan.accountId) || !plan.ready) continue;
      if (plan.listing && (plan.listing.status === "active" || plan.listing.status === "pending")) continue;
      // Already on the marketplace with a failed update: publishing would make a second listing.
      if (plan.listing?.status === "error" && !plan.listing.externalId.startsWith("pending:")) continue;
      const draft = draftFor(planned.product, plan);
      const listingId = await createPendingListing({
        workspaceId: workspace.id,
        channelAccountId: plan.accountId,
        skuId: planned.product.sku_id,
        priceMinor: draft.priceMinor,
        quantity: draft.quantity,
        titleSnapshot: planned.product.title,
      });
      jobIds.push(
        await enqueueListingCreateJob({
          workspaceId: workspace.id,
          channelAccountId: plan.accountId,
          channelListingId: listingId,
          draft,
          quantity: draft.quantity,
          ledgerSeq: Number(planned.product.last_event_seq),
        }),
      );
      count++;
    }
  }
  if (jobIds.length) {
    await logActivity({
      workspaceId: workspace.id,
      actorUserId: userId,
      message: `Publish many: ${count} listing${count === 1 ? "" : "s"} sent.`,
    });
    await requestPushesOrRun(jobIds);
  }
  const ids = [...byProduct.keys()].map((id) => `ids=${id}`).join("&");
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue/publish?${ids}&notice=${encodeURIComponent(`Publishing ${count} listing${count === 1 ? "" : "s"}. This page updates as they go live.`)}`,
  );
}
