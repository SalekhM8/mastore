"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createPendingListing } from "@/db/catalogue";
import { logActivity } from "@/db/ops";
import { enqueueListingCreateJob } from "@/db/push-jobs";
import { draftFor, planProduct, saveChoice } from "@/jobs/listing-plan";
import { requestPushesOrRun } from "@/jobs/push";
import { requireWorkspace } from "@/lib/workspace";

/**
 * One form for every channel. Saves each channel's category and answers, then publishes to every
 * ticked channel that is ready. Channels that are not ready are reported, not half-published.
 */
export async function publishEverywhere(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const productId = String(formData.get("productId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(productId)) redirect("/app/catalogue?error=Bad+request");
  const back = `/app/catalogue/${productId}`;
  const intent = String(formData.get("intent") ?? "publish");

  // 1. Save the seller's category picks and answers per account.
  const byAccount = new Map<string, { category?: [string, string]; values: Record<string, string> }>();
  for (const [key, raw] of formData.entries()) {
    const value = String(raw).trim();
    const cat = /^cat:([0-9a-f-]{36})$/.exec(key);
    const val = /^val:([0-9a-f-]{36}):(.+)$/.exec(key);
    if (cat?.[1] && value) {
      const sep = value.indexOf("|");
      const entry = byAccount.get(cat[1]) ?? { values: {} };
      entry.category = [value.slice(0, sep), value.slice(sep + 1)];
      byAccount.set(cat[1], entry);
    } else if (val?.[1] && val[2] && value) {
      const entry = byAccount.get(val[1]) ?? { values: {} };
      entry.values[val[2]] = value;
      byAccount.set(val[1], entry);
    }
  }
  for (const [accountId, e] of byAccount) {
    await saveChoice(productId, accountId, {
      ...(e.category ? { category_id: e.category[0], category_name: e.category[1] } : {}),
      values: e.values,
    });
  }
  if (intent === "save") {
    revalidatePath(back);
    redirect(`${back}?notice=${encodeURIComponent("Saved.")}`);
  }

  // 2. Publish to every ticked, ready channel.
  const ticked = new Set(formData.getAll("publish").map(String));
  const planned = await planProduct(workspace.id, productId);
  if (!planned) redirect("/app/catalogue?error=Not+found");
  const { product, plans } = planned;
  const sent: string[] = [];
  const blocked: string[] = [];
  const jobIds: string[] = [];
  for (const plan of plans) {
    if (!ticked.has(plan.accountId)) continue;
    if (plan.listing && plan.listing.status === "active") continue;
    if (!plan.ready) {
      const why = [...plan.problems, ...plan.missing.map((m) => `${m.label ?? m.name} is needed`)];
      blocked.push(`${plan.label}: ${why.join(", ") || plan.unavailable || "not ready"}`);
      continue;
    }
    const draft = draftFor(product, plan);
    const listingId = await createPendingListing({
      workspaceId: workspace.id,
      channelAccountId: plan.accountId,
      skuId: product.sku_id,
      priceMinor: draft.priceMinor,
      quantity: draft.quantity,
      titleSnapshot: product.title,
    });
    jobIds.push(
      await enqueueListingCreateJob({
        workspaceId: workspace.id,
        channelAccountId: plan.accountId,
        channelListingId: listingId,
        draft,
        quantity: draft.quantity,
        ledgerSeq: Number(product.last_event_seq),
      }),
    );
    sent.push(plan.label);
  }
  if (jobIds.length) {
    await logActivity({
      workspaceId: workspace.id,
      skuId: product.sku_id,
      message: `${product.title}: publishing to ${sent.join(", ")}.`,
    });
    await requestPushesOrRun(jobIds);
  }
  revalidatePath(back);
  const notice = sent.length ? `Publishing to ${sent.join(", ")}.` : "Nothing was published.";
  redirect(
    `${back}?${blocked.length ? `error=${encodeURIComponent(`${notice} Not ready: ${blocked.join(". ")}`)}` : `notice=${encodeURIComponent(notice)}`}`,
  );
}

/** Bulk: publish every ticked product/shop pair that is ready. Pairs are "productId:accountId". */
export async function publishMany(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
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
      message: `Bulk publish: ${count} listing${count === 1 ? "" : "s"} sent.`,
    });
    await requestPushesOrRun(jobIds);
  }
  const ids = [...byProduct.keys()].map((id) => `ids=${id}`).join("&");
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue/publish?${ids}&notice=${encodeURIComponent(`Publishing ${count} listing${count === 1 ? "" : "s"}. This page updates as they go live.`)}`,
  );
}
