import type { ChannelAccountRow } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import {
  findListingByExternalId,
  itemTypeForSku,
  listingsForSkuOnAccount,
  recordDesiredQuantity,
  recordListingStatus,
  recordRemoteQuantity,
  recordSaleOnOwnShop,
  toListingRef,
} from "@/db/listings";
import { logActivity, productTitleForSku, raiseIncident } from "@/db/ops";
import { enqueueStockJob } from "@/db/push-jobs";
import { createReturnRequest } from "@/db/returns";
import type { Channel, NormalisedInbound } from "@/domain/channels/types";
import { bufferFor, onHandFromShown, shownQuantity } from "@/domain/ledger/buffer";
import { planInbound } from "@/domain/ledger/inbound";
import { notification } from "@/domain/notifications";
import { withContext } from "@/lib/log";
import { alertOwner, reportSignInLost } from "./alerts";
import { productOfSku, pushNotify } from "./app-notify";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { followListingDetails } from "./follow-details";
import { importOneListing } from "./import";
import { requestPushesOrRun } from "./push";

/**
 * Shared by webhook ingest and the order poll: takes normalised inbound events for one account
 * and drives the ledger. Whether an event came by webhook or poll makes no difference here,
 * which is what makes reconciliation a true safety net.
 */

export interface InboundSummary {
  applied: number;
  duplicates: number;
  unmatched: number;
  ignored: number;
  jobsRequested: number;
  oversells: number;
}

async function currentOnHand(skuId: string): Promise<number> {
  const rows = await db()<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${skuId}`;
  return rows[0]?.on_hand ?? 0;
}

/** Fallback when a channel reports the order id differently in returns than in sales: match the line id. */
async function skuForLineId(workspaceId: string, accountId: string, lineId: string): Promise<string | null> {
  const rows = await db()<{ sku_id: string }[]>`
    select sku_id from public.ledger_events
    where workspace_id = ${workspaceId} and source_channel_account_id = ${accountId} and kind = 'sale'
      and metadata->>'external_line_id' = ${lineId}
    order by seq desc limit 1`;
  return rows[0]?.sku_id ?? null;
}

/** How many the sale on this order line took, as Mastore recorded it. */
async function soldOnOrderLine(workspaceId: string, saleKey: string): Promise<number | null> {
  const rows = await db()<{ q: number }[]>`
    select abs(quantity_delta)::int as q from public.ledger_events
    where workspace_id = ${workspaceId} and idempotency_key = ${saleKey} and kind = 'sale' limit 1`;
  return rows[0]?.q ?? null;
}

async function skuForOrderLine(workspaceId: string, saleKey: string): Promise<string | null> {
  const rows = await db()<{ sku_id: string }[]>`
    select sku_id from public.ledger_events where workspace_id = ${workspaceId} and idempotency_key = ${saleKey} limit 1`;
  return rows[0]?.sku_id ?? null;
}

/** "updating 2 other marketplaces", for activity lines. */
export function otherMarketplaces(n: number): string {
  return n === 0 ? "no other marketplaces to update" : `updating ${n} other marketplace${n === 1 ? "" : "s"}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export async function processInbound(
  account: ChannelAccountRow,
  events: readonly NormalisedInbound[],
  source: "webhook" | "poll",
): Promise<InboundSummary> {
  const channel: Channel = account.channel;
  const label = CHANNEL_LABEL[channel];
  const log = withContext({ workspaceId: account.workspace_id, channel, channelAccountId: account.id });
  const summary: InboundSummary = {
    applied: 0,
    duplicates: 0,
    unmatched: 0,
    ignored: 0,
    jobsRequested: 0,
    oversells: 0,
  };
  const jobIds: string[] = [];

  for (const inbound of events) {
    const plan = planInbound({ channel, externalAccountId: account.external_account_id, inbound });
    switch (plan.type) {
      case "ignore":
        summary.ignored++;
        continue;
      case "cancel_requested": {
        // Told once per order line, however many times the poll and the notification repeat it.
        const seen = await db()`
          select 1 from public.activity_log
          where channel_account_id = ${account.id} and context->>'cancel_requested_line' = ${plan.externalLineId}
          limit 1`;
        if (seen.length) {
          summary.duplicates++;
          continue;
        }
        const saleKey = `${channel}:${account.external_account_id}:orderline:${plan.externalOrderId}/${plan.externalLineId}:sale`;
        const skuId = await skuForOrderLine(account.workspace_id, saleKey);
        const item = await productTitleForSku(skuId);
        // On Amazon (seller-fulfilled) a buyer's request cancels nothing: the seller has to cancel the order.
        const howToCancel =
          channel === "amazon"
            ? "Cancel it in Amazon Seller Central (Orders > Manage orders > Cancel order)"
            : `Cancel it on ${label}`;
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          ...(skuId ? { skuId } : {}),
          level: "warn",
          message: `${label}: the buyer asked to cancel order ${plan.externalOrderId}${item ? ` for ${item}` : ""}${plan.reason ? ` (${plan.reason})` : ""}. Don't post it. ${howToCancel}, and Mastore puts the stock back when ${label} confirms the cancellation.`,
          context: {
            cancel_requested_order: plan.externalOrderId,
            cancel_requested_line: plan.externalLineId,
          },
        });
        await pushNotify(
          account.workspace_id,
          notification.cancelRequest({ marketplace: label, orderId: plan.externalOrderId, title: item ?? null }),
        );
        summary.applied++;
        continue;
      }
      case "auth_revoked":
        await reportSignInLost({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          channel,
          detail: "channel reported revocation",
        });
        continue;
      case "listing_changed": {
        // The seller changed the listing on the marketplace itself. Follow the marketplace: read the
        // live quantity, and if it disagrees with the ledger, record a manual adjustment sourced from
        // this account so every other channel is updated and this one is not pushed back.
        const listing = await findListingByExternalId(account.id, plan.externalListingId);
        if (!listing) {
          // A listing Mastore has never seen, announced by the channel (eBay ItemListed): import it now.
          const imported = await importOneListing(account, plan.externalListingId);
          if ("added" in imported && imported.added > 0) summary.applied++;
          else summary.ignored++;
          continue;
        }
        let quantity = plan.quantity;
        let status = plan.status;
        if ((quantity === undefined || status === undefined) && listing.managed) {
          const connector = getConnector(channel);
          const fresh = await loadFreshAccount(channel, account.id);
          if (connector?.snapshotListing && fresh.ok) {
            const snap = await connector.snapshotListing(fresh.context, toListingRef(listing));
            if (snap.kind === "ok") {
              if (!plan.detailsOnly) quantity = snap.value.available;
              status = snap.value.status;
              await followListingDetails({
                workspaceId: account.workspace_id,
                accountId: account.id,
                channel,
                listing,
                live: { priceMinor: snap.value.priceMinor, title: snap.value.title },
                source,
              });
            }
          }
        }
        if (status === "ended" && listing.status !== "ended") {
          await recordListingStatus(listing.id, "ended");
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId: listing.sku_id,
            message: `${label}: ${(await productTitleForSku(listing.sku_id)) ?? listing.title_snapshot ?? `listing ${plan.externalListingId}`} was ended on ${label}. Mastore no longer updates it there and your stock is unchanged. To sell it on ${label} again, publish it from the product page.`,
          });
        }
        if (quantity !== undefined) {
          await recordRemoteQuantity(listing.id, quantity);
          if (listing.managed && listing.sku_id && status !== "ended") {
            const onHand = await currentOnHand(listing.sku_id);
            // This shop shows the real count less its hold-back; compare like with like.
            const held = bufferFor(channel, account.account_settings.defaults as Record<string, unknown> | undefined);
            const itemType = await itemTypeForSku(listing.sku_id);
            // The count Mastore itself last sent here coming back (a shop announcing Mastore's own write,
            // possibly after a sale elsewhere has moved stock on) is not the seller's edit. Following it
            // would put back the units that sale took.
            const ownWrite = listing.pushed_quantity !== null && quantity === Number(listing.pushed_quantity);
            if (!ownWrite && quantity !== shownQuantity(onHand, held, itemType)) {
              const result = await applyLedgerEvent({
                workspaceId: account.workspace_id,
                skuId: listing.sku_id,
                kind: "manual_adjust",
                quantityDelta: onHandFromShown(quantity, held, itemType) - onHand,
                idempotencyKey: `${channel}:${account.external_account_id}:listing:${plan.externalListingId}:edit:${inbound.occurredAt}`,
                actor: `system:${channel}_edit`,
                sourceChannelAccountId: account.id,
                occurredAt: inbound.occurredAt,
                metadata: { remote_quantity: quantity, previous_on_hand: onHand, source },
              });
              if (!result.duplicate) {
                summary.applied++;
                jobIds.push(...result.job_ids);
                await logActivity({
                  workspaceId: account.workspace_id,
                  channelAccountId: account.id,
                  skuId: listing.sku_id,
                  message: `${label}: ${(await productTitleForSku(listing.sku_id)) ?? listing.title_snapshot ?? "a listing"} changed to ${quantity} on ${label}. Mastore followed it: stock now ${result.on_hand}, ${otherMarketplaces(result.job_ids.length)}.`,
                  context: { event_seq: result.event_seq, source },
                });
              }
              continue;
            }
          }
        }
        summary.ignored++;
        continue;
      }
      case "ledger": {
        let skuId: string | null = null;
        if (plan.externalListingId) {
          const listing = await findListingByExternalId(account.id, plan.externalListingId);
          skuId = listing?.sku_id ?? null;
        } else {
          const saleKey = plan.idempotencyKey.replace(/:(cancel|return)$/, ":sale");
          skuId =
            (await skuForOrderLine(account.workspace_id, saleKey)) ??
            (await skuForLineId(account.workspace_id, account.id, plan.externalLineId));
        }
        if (!skuId) {
          summary.unmatched++;
          if (plan.kind === "sale") {
            // Only what Mastore already holds: the listing may be known (imported) but not yet linked.
            const known = plan.externalListingId
              ? await findListingByExternalId(account.id, plan.externalListingId)
              : null;
            const name = known?.title_snapshot ?? null;
            const incident = await raiseIncident({
              workspaceId: account.workspace_id,
              kind: "unmatched_sale",
              severity: 2,
              channelAccountId: account.id,
              key: plan.externalListingId ?? plan.externalOrderId,
              details: {
                external_order_id: plan.externalOrderId,
                external_line_id: plan.externalLineId,
                external_listing_id: plan.externalListingId,
                listing_title: name,
                source,
              },
            });
            if (incident.fresh)
              await logActivity({
                workspaceId: account.workspace_id,
                channelAccountId: account.id,
                level: "warn",
                message: `${label}: order ${plan.externalOrderId} sold ${name ? `"${name}"` : `listing ${plan.externalListingId ?? "(no listing number)"}`}, which is not linked to a product in Mastore, so stock on your other marketplaces was not changed. If you sell it elsewhere, lower its stock there by hand, then link the listing to its product (import it from Marketplaces and check it).`,
                context: { external_order_id: plan.externalOrderId },
              });
          }
          if (plan.kind === "cancellation") await confirmCancelRequest(account.workspace_id, account.id, label, plan);
          continue;
        }
        if (plan.kind === "return") {
          // A return after dispatch waits for the seller: the item may be damaged.
          const fresh = await createReturnRequest({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId,
            externalOrderId: plan.externalOrderId,
            externalLineId: plan.externalLineId,
            quantity: plan.quantityDelta,
            occurredAt: plan.occurredAt,
            reason: typeof plan.metadata.reason === "string" ? plan.metadata.reason : null,
          });
          if (fresh) {
            summary.applied++;
            await logActivity({
              workspaceId: account.workspace_id,
              channelAccountId: account.id,
              skuId,
              level: "warn",
              message: `${label}: ${plan.quantityDelta} × ${(await productTitleForSku(skuId)) ?? "item"} returned on order ${plan.externalOrderId}. Check it, then choose on Returns whether to put it back on sale.`,
            });
            await pushNotify(
              account.workspace_id,
              notification.returned({ marketplace: label, title: (await productTitleForSku(skuId)) ?? "An item" }),
            );
          } else summary.duplicates++;
          continue;
        }
        let quantityDelta = plan.quantityDelta;
        if (plan.kind === "cancellation" && quantityDelta <= 0) {
          // The channel no longer says how many (Amazon zeroes a cancelled line): put back what was sold.
          const sold = await soldOnOrderLine(account.workspace_id, plan.idempotencyKey.replace(/:cancel$/, ":sale"));
          if (!sold) {
            await confirmCancelRequest(account.workspace_id, account.id, label, plan);
            summary.ignored++;
            continue;
          }
          quantityDelta = sold;
        }
        const result = await applyLedgerEvent({
          workspaceId: account.workspace_id,
          skuId,
          kind: plan.kind,
          quantityDelta,
          idempotencyKey: plan.idempotencyKey,
          actor: `system:${channel}_${source}`,
          sourceChannelAccountId: account.id,
          occurredAt: plan.occurredAt,
          metadata: {
            ...plan.metadata,
            external_order_id: plan.externalOrderId,
            external_line_id: plan.externalLineId,
            source,
          },
        });
        if (result.duplicate) {
          summary.duplicates++;
          continue;
        }
        summary.applied++;
        jobIds.push(...result.job_ids);
        // The shop it happened on gets no update from the ledger. A sale there is already off its count;
        // a cancellation is not always back on it (Etsy leaves it off), so that shop is sent the count.
        const ownJobs: string[] = [];
        if (account.sync_enabled) {
          const held = bufferFor(channel, account.account_settings.defaults as Record<string, unknown> | undefined);
          const shown = shownQuantity(Number(result.on_hand), held, await itemTypeForSku(skuId));
          for (const own of await listingsForSkuOnAccount(account.id, skuId)) {
            if (
              plan.kind === "sale" &&
              (await recordSaleOnOwnShop(own.id, Number(result.event_seq), Number(result.on_hand), shown))
            )
              continue;
            await recordDesiredQuantity(own.id, Number(result.on_hand));
            ownJobs.push(
              await enqueueStockJob({
                workspaceId: account.workspace_id,
                channelAccountId: account.id,
                channelListingId: own.id,
                quantity: Math.max(Number(result.on_hand), 0),
                ledgerSeq: Number(result.event_seq),
                priority: 0,
              }),
            );
          }
          jobIds.push(...ownJobs);
        }
        const verb = plan.kind === "sale" ? "sold" : plan.kind === "cancellation" ? "cancelled" : "returned";
        const item = (await productTitleForSku(skuId)) ?? "item";
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          skuId,
          message: `${label}: ${Math.abs(quantityDelta)} × ${item} ${verb} (order ${plan.externalOrderId}), stock now ${result.on_hand}. ${
            ownJobs.length && result.job_ids.length === 0
              ? `Updating ${label}`
              : `${capitalise(otherMarketplaces(result.job_ids.length))}${ownJobs.length ? ` and ${label}` : ""}`
          }.`,
          context: { event_seq: result.event_seq, external_order_id: plan.externalOrderId, source },
        });
        // A sale that sold after it had sold out is told once, as "sold twice" (alertOwner below).
        if (plan.kind === "sale" && !result.incident_id) {
          await pushNotify(
            account.workspace_id,
            notification.sale({
              marketplace: label,
              quantity: Math.abs(quantityDelta),
              title: item === "item" ? "An item" : item,
              left: Math.max(Number(result.on_hand), 0),
              productId: await productOfSku(skuId),
            }),
          );
        }
        if (result.incident_id) {
          summary.oversells++;
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId,
            level: "error",
            message: `Sold when out of stock: ${label} sold ${item} on order ${plan.externalOrderId} after it had sold out. Mastore has set it to 0 everywhere. If you cannot send it, message the buyer, then cancel and refund order ${plan.externalOrderId} on ${label}.`,
            context: { incident_id: result.incident_id, external_order_id: plan.externalOrderId },
          });
          await alertOwner({
            kind: "oversell",
            workspaceId: account.workspace_id,
            incidentId: result.incident_id,
            channel,
            productTitle: item === "item" ? null : item,
            orderId: plan.externalOrderId,
          });
        }
      }
    }
  }
  summary.jobsRequested = (await requestPushesOrRun(jobIds)).sent;
  log.info({ ...summary, source }, "inbound processed");
  return summary;
}

/**
 * The marketplace confirmed a cancellation Mastore has no stock to put back for (the line was never
 * linked to a product): the buyer's request is settled all the same, so its "Don't post it" banner goes.
 * Recorded only when there was such a request.
 */
async function confirmCancelRequest(
  workspaceId: string,
  accountId: string,
  label: string,
  plan: { externalOrderId: string; externalLineId: string },
): Promise<void> {
  const asked = await db()`
    select 1 from public.activity_log
    where channel_account_id = ${accountId} and context->>'cancel_requested_line' = ${plan.externalLineId}
      and not exists (select 1 from public.activity_log d
                      where d.channel_account_id = ${accountId} and d.context->>'cancel_confirmed_line' = ${plan.externalLineId})
    limit 1`;
  if (!asked.length) return;
  await logActivity({
    workspaceId,
    channelAccountId: accountId,
    message: `${label} confirmed order ${plan.externalOrderId} is cancelled.`,
    context: { cancel_confirmed_line: plan.externalLineId },
  });
}
