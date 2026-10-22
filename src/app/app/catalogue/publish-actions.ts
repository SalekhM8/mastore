"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { publishNotice } from "@/domain/listings/sell-on";
import { type ChannelAnswers, OperationError, publish } from "@/lib/operations/catalogue";
import { publishPairs } from "@/lib/operations/publish-many";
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
  const n = publishNotice(r);
  redirect(`${back}?${n.ok ? "notice" : "error"}=${encodeURIComponent(n.text)}`);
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
  const count = await publishPairs(
    { workspaceId: workspace.id, userId },
    pairs.map(([productId, accountId]) => ({ productId, accountId })),
  );
  const byProduct = new Set(pairs.map(([productId]) => productId));
  const ids = [...byProduct].map((id) => `ids=${id}`).join("&");
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue/publish?${ids}&notice=${encodeURIComponent(`Publishing ${count} listing${count === 1 ? "" : "s"}. This page updates as they go live.`)}`,
  );
}
