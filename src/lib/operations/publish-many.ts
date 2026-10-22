import { createPendingListing } from "@/db/catalogue";
import { logActivity } from "@/db/ops";
import { enqueueListingCreateJob } from "@/db/push-jobs";
import { type ChannelPlan, draftFor, planProduct } from "@/jobs/listing-plan";
import { requestPushesOrRun } from "@/jobs/push";
import type { Actor } from "./catalogue";

/**
 * Publish many: several products to several shops at once. The web's /app/catalogue/publish and
 * the phone app both use these, so a product/shop pair is publishable in both or neither.
 */

/** Plan many products at once, a few at a time so marketplaces are not flooded. */
export async function planAll(workspaceId: string, ids: readonly string[]) {
  const out: { id: string; title: string; plans: ChannelPlan[] }[] = [];
  const queue = [...ids];
  async function worker() {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const r = await planProduct(workspaceId, id);
      if (r) out.push({ id, title: r.product.title, plans: r.plans });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  return ids.map((id) => out.find((o) => o.id === id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
}

/** One product against one shop, in the seller's words, and whether it can be published from here. */
export function publishCell(p: ChannelPlan): {
  text: string;
  tone: "ok" | "ink" | "ink2" | "bad" | "warn";
  publishable: boolean;
} {
  const l = p.listing;
  if (l?.status === "active" && !l.externalId.startsWith("pending:"))
    return { text: "Live", tone: "ok", publishable: false };
  if (l?.status === "pending") return { text: "Publishing…", tone: "ink", publishable: false };
  if (l?.status === "active" && !l.managed)
    return { text: "Listed, not synced by Mastore", tone: "ink2", publishable: false };
  if (p.unavailable) return { text: "Coming next", tone: "ink2", publishable: false };
  // A failed listing the marketplace already has is retried on the product page, never published twice.
  if (l?.status === "error" && !l.externalId.startsWith("pending:"))
    return { text: `Failed: ${l.error ?? "the last update was refused"}`, tone: "bad", publishable: false };
  if (p.blocker) return { text: p.blocker.message, tone: "warn", publishable: false };
  const failed = l?.status === "error" ? `Failed: ${l.error ?? "the marketplace refused it"}. ` : "";
  if (p.ready)
    return failed
      ? { text: `${failed}Ready to try again`, tone: "bad", publishable: true }
      : { text: "Ready", tone: "ok", publishable: true };
  const why = [...p.problems.map((x) => x.replace(/\.$/, "")), ...p.missing.map((m) => m.label ?? m.name)];
  return {
    text: `${failed}Needs: ${why.slice(0, 2).join(", ") || "a detail on the product page"}${why.length > 2 ? "…" : ""}`,
    tone: failed ? "bad" : "warn",
    publishable: false,
  };
}

/** Publish every pair that is ready, re-planned now. Returns how many listings were sent. */
export async function publishPairs(
  actor: Actor,
  pairs: readonly { productId: string; accountId: string }[],
): Promise<number> {
  const byProduct = new Map<string, Set<string>>();
  for (const { productId, accountId } of pairs)
    byProduct.set(productId, (byProduct.get(productId) ?? new Set()).add(accountId));
  const jobIds: string[] = [];
  let count = 0;
  for (const [productId, accounts] of byProduct) {
    const planned = await planProduct(actor.workspaceId, productId);
    if (!planned) continue;
    for (const plan of planned.plans) {
      if (!accounts.has(plan.accountId) || !plan.ready) continue;
      if (plan.listing && (plan.listing.status === "active" || plan.listing.status === "pending")) continue;
      // Already on the marketplace with a failed update: publishing would make a second listing.
      if (plan.listing?.status === "error" && !plan.listing.externalId.startsWith("pending:")) continue;
      const draft = draftFor(planned.product, plan);
      const listingId = await createPendingListing({
        workspaceId: actor.workspaceId,
        channelAccountId: plan.accountId,
        skuId: planned.product.sku_id,
        priceMinor: draft.priceMinor,
        quantity: draft.quantity,
        titleSnapshot: planned.product.title,
      });
      jobIds.push(
        await enqueueListingCreateJob({
          workspaceId: actor.workspaceId,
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
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      message: `Publish many: ${count} listing${count === 1 ? "" : "s"} sent.`,
    });
    await requestPushesOrRun(jobIds);
  }
  return count;
}
