import { z } from "zod";
import { parseSizeCm } from "@/connectors/tiktok";
import {
  type ChannelAccountRow,
  disconnectAccount,
  getChannelAccount,
  mergeAccountSettings,
} from "@/db/channel-accounts";
import { db } from "@/db/client";
import { logActivity, resolveIncidents } from "@/db/ops";
import type { Channel } from "@/domain/channels/types";
import { CHANNEL_LABEL, getConnector } from "@/jobs/connectors";
import { loadFreshAccount } from "@/jobs/credentials";
import { checkAccountHealth } from "@/jobs/health";
import { requestImport } from "@/jobs/import";
import { pollOrdersForAccount, reconcileListingsForAccount } from "@/jobs/reconcile";
import { withContext } from "@/lib/log";
import { recordUsage } from "@/lib/usage";
import { type Actor, OperationError } from "./catalogue";

/**
 * What a seller can do to a connected marketplace, as plain functions: the web's Marketplaces page
 * and the phone app call these, so the same change behaves and is worded the same from both. Who may
 * do what (the owner for the sync switch and disconnecting) is checked by the caller, as the web does.
 */

const NOT_FOUND = "That marketplace could not be found. Refresh the page and try again.";

/** One of the actor's workspace's connected accounts, or the seller-facing "not found". */
export async function accountOf(actor: Pick<Actor, "workspaceId">, accountId: string): Promise<ChannelAccountRow> {
  const row = /^[0-9a-f-]{36}$/.test(accountId) ? await getChannelAccount(accountId) : null;
  if (!row || row.workspace_id !== actor.workspaceId) throw new OperationError(NOT_FOUND);
  return row;
}

/** Pause or resume one shop. Off stops Mastore sending changes there. */
/** What turning one shop's sync on or off means, said the same on the web and in the app. */
export function syncSwitchMessage(enabled: boolean): string {
  return enabled
    ? "Sync on. Stock changes go to this shop again."
    : "Sync off. Stock changes from sales and edits no longer go to this shop until you turn it on. What you do there yourself from Mastore, like publishing or ending a listing, still goes.";
}

export async function setSyncEnabled(actor: Actor, accountId: string, enabled: boolean): Promise<void> {
  const row = await accountOf(actor, accountId);
  await db()`update public.channel_accounts set sync_enabled = ${enabled}
             where id = ${accountId} and workspace_id = ${actor.workspaceId}`;
  // With sync off Mastore stops comparing counts there, so a "counts differ" problem can't clear itself.
  if (!enabled) await resolveIncidents({ workspaceId: actor.workspaceId, kind: "drift", channelAccountId: accountId });
  recordUsage(actor, "sync_switched", { on: enabled, marketplace: row.channel });
}

/** Why an import did not run, in the seller's words, with what to do next. */
function importSkippedMessage(label: string, reason: string): string {
  if (reason === "refresh_failed" || reason === "no_credentials")
    return `${label} no longer accepts Mastore's sign-in, so nothing was imported. Reconnect ${label}, then import again.`;
  if (reason === "no_connector") return `Mastore can't import from ${label} yet.`;
  return `The import from ${label} did not run. Try again in a few minutes.`;
}

/**
 * Import the account's listings: after the response (the page shows progress as it runs), or here
 * when there is no request to answer first.
 */
export async function importListings(actor: Actor, accountId: string): Promise<string> {
  const row = await accountOf(actor, accountId);
  recordUsage(actor, "import_requested", { marketplace: row.channel });
  const how = await requestImport({ channelAccountId: row.id, workspaceId: actor.workspaceId, channel: row.channel });
  withContext({ workspaceId: actor.workspaceId, channel: row.channel, channelAccountId: row.id }).info(
    { how },
    "import requested",
  );
  if (how === "queued") return "Import started. This page updates as it runs.";
  const [after] = await db()<{ s: { state?: string; seen?: number; created?: number; error?: string } | null }[]>`
    select account_settings->'import' as s from public.channel_accounts where id = ${row.id}`;
  const s = after?.s;
  if (s?.state === "done") return `Imported ${s.seen ?? 0} listings, ${s.created ?? 0} new products.`;
  if (s?.state === "failed") return `Import failed: ${s.error ?? "unknown error"}`;
  return importSkippedMessage(CHANNEL_LABEL[row.channel], "not_run");
}

/**
 * "Check this shop now": recent orders, then (if syncing) listings against Mastore's counts, then the
 * shop's health. `ok` is false when the health check found a problem.
 */
export async function checkShopNow(actor: Actor, accountId: string): Promise<{ text: string; ok: boolean }> {
  const row = await accountOf(actor, accountId);
  const r = await pollOrdersForAccount(row);
  const l = row.sync_enabled ? await reconcileListingsForAccount(row) : null;
  const h = await checkAccountHealth(row);
  const why = (reason: string) =>
    reason === "rate_limited"
      ? "the marketplace asked Mastore to slow down for a moment; it tries again by itself"
      : reason === "refresh_failed" || reason === "auth_revoked"
        ? "the marketplace no longer accepts Mastore's sign-in, so reconnect it"
        : "the marketplace did not answer; Mastore tries again by itself";
  const orders =
    "skipped" in r
      ? `Orders not checked: ${why(r.skipped)}.`
      : `Orders checked (${r.events} recent line${r.events === 1 ? "" : "s"}).`;
  const listings =
    l === null
      ? ""
      : "skipped" in l
        ? ` Listings not checked: ${why(l.skipped)}.`
        : ` ${l.checked} listing${l.checked === 1 ? "" : "s"} checked${l.followed ? `, ${l.followed} changed on the marketplace and followed` : ""}${l.corrected ? `, ${l.corrected} corrected` : ""}.`;
  const health =
    "skipped" in h
      ? ""
      : h.ok
        ? " Every check passed."
        : ` Problem: ${h.failed.map((f) => `can't ${f.label}`).join(", ")}.`;
  return { text: orders + listings + health, ok: !("ok" in h && !h.ok) };
}

/** Stop syncing an account and forget its sign-in. Its listings stay live on the marketplace. */
/**
 * Takes down what Mastore set up on the seller's own store (Shopify and WooCommerce webhooks) while
 * its credentials still work. Best effort: a store that is unreachable or already revoked Mastore
 * must not stop the seller disconnecting; its webhooks then fail and the store disables them.
 */
async function removeStoreWebhooks(channel: Channel, accountId: string): Promise<void> {
  const connector = getConnector(channel);
  if (!connector?.unsubscribeSellerEvents) return;
  const log = withContext({ channel, channelAccountId: accountId });
  try {
    const fresh = await loadFreshAccount(channel, accountId);
    if (!fresh.ok) return;
    const r = await connector.unsubscribeSellerEvents(fresh.context);
    log.info({ result: r.kind }, "store webhooks removed on disconnect");
  } catch (e) {
    log.warn({ err: e }, "could not remove store webhooks on disconnect");
  }
}

export async function disconnectShop(actor: Actor, accountId: string): Promise<string> {
  const row = await accountOf(actor, accountId);
  recordUsage(actor, "marketplace_disconnected", { marketplace: row.channel });
  const label = CHANNEL_LABEL[row.channel];
  await removeStoreWebhooks(row.channel, row.id);
  if (!(await disconnectAccount(actor.workspaceId, row.id)))
    throw new OperationError(`${label} was already disconnected.`);
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    channelAccountId: row.id,
    message: `${label} account ${row.display_name} disconnected. Its listings stay live on ${label}; Mastore no longer updates them.`,
  });
  return `${label} disconnected. Your listings are still live on ${label}, and Mastore no longer updates them.`;
}

const Price = z.object({
  price_adjust_type: z.enum(["none", "percent", "fixed"]),
  price_adjust_value: z.coerce.number().min(-90).max(500).default(0),
  price_round: z.enum(["none", "99"]),
  stock_buffer: z.coerce.number().int().min(0).max(50).default(0),
});

const Ebay = z.object({
  ebay_shippingService: z.string().regex(/^UK_[A-Za-z0-9_]+$/),
  ebay_shippingCost: z.coerce.number().min(0).max(1000),
  ebay_dispatchDays: z.enum(["0", "1", "2", "3", "4", "5", "10"]),
  ebay_returns: z.enum(["none", "14_Buyer", "30_Buyer", "30_Seller", "60_Seller"]),
  ebay_postalCode: z.string().trim().max(10).optional(),
});

const TikTok = z.object({
  tiktok_weight_kg: z.coerce.number().positive().max(100),
  tiktok_size_cm: z
    .string()
    .trim()
    .refine((v) => parseSizeCm(v) !== null),
});

const Etsy = z.object({
  etsy_who_made: z.enum(["i_did", "collective", "someone_else"]),
  etsy_is_supply: z.enum(["false", "true"]),
  etsy_when_made: z.string().regex(/^[a-z0-9_]+$/),
});

/**
 * Shop-level defaults, asked once per connected shop and reused on every product: the price rule
 * and hold-back for every shop, plus postage and returns (eBay), the three answers (Etsy), or parcel
 * size (TikTok). `raw` holds the form's values as text, exactly as the web form posts them.
 */
export async function saveShopSettings(
  actor: Pick<Actor, "workspaceId">,
  accountId: string,
  raw: Readonly<Record<string, unknown>>,
): Promise<void> {
  const row = await accountOf(actor, accountId);
  recordUsage(actor, "marketplace_settings_saved", { marketplace: row.channel });
  const price = Price.safeParse(raw);
  if (!price.success) throw new OperationError("Check the price rule.");
  const priceDefaults = {
    price_adjust_type: price.data.price_adjust_type,
    // Percent as entered; fixed amounts in pence.
    price_adjust_value: String(
      price.data.price_adjust_type === "fixed"
        ? Math.round(price.data.price_adjust_value * 100)
        : price.data.price_adjust_value,
    ),
    price_round: price.data.price_round,
    stock_buffer: String(price.data.stock_buffer),
  };
  let defaults: Record<string, string>;
  if (row.channel === "ebay") {
    const f = Ebay.safeParse(raw);
    if (!f.success) throw new OperationError("Check the postage and returns settings.");
    const [days, paidBy] = f.data.ebay_returns === "none" ? ["", ""] : f.data.ebay_returns.split("_");
    defaults = {
      ebay_shippingService: f.data.ebay_shippingService,
      ebay_shippingCostMinor: String(Math.round(f.data.ebay_shippingCost * 100)),
      ebay_dispatchDays: f.data.ebay_dispatchDays,
      ebay_returnsAccepted: f.data.ebay_returns === "none" ? "false" : "true",
      ...(days ? { ebay_returnsWithin: `Days_${days}`, ebay_returnsPaidBy: paidBy as string } : {}),
      ...(f.data.ebay_postalCode ? { ebay_postalCode: f.data.ebay_postalCode.toUpperCase() } : {}),
    };
  } else if (row.channel === "etsy") {
    const f = Etsy.safeParse(raw);
    if (!f.success) throw new OperationError("Answer all three questions.");
    defaults = f.data;
  } else if (row.channel === "tiktok") {
    const f = TikTok.safeParse(raw);
    if (!f.success)
      throw new OperationError(
        "Enter a parcel weight in kg (for example 0.5) and a size in cm (for example 30 x 20 x 5).",
      );
    defaults = { tiktok_weight_kg: String(f.data.tiktok_weight_kg), tiktok_size_cm: f.data.tiktok_size_cm };
  } else {
    defaults = {};
  }
  await mergeAccountSettings(accountId, {
    defaults: { ...((row.account_settings.defaults as object) ?? {}), ...defaults, ...priceDefaults },
  });
}
