import type { ChannelAccountRow } from "@/db/channel-accounts";
import { setAccountStatus } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import {
  addOwnFields,
  findListingByExternalId,
  mastoreValuesForListing,
  recordListingDetails,
  recordListingStatus,
  recordRemoteQuantity,
  toListingRef,
} from "@/db/listings";
import { logActivity, raiseIncident } from "@/db/ops";
import { createReturnRequest } from "@/db/returns";
import type { Channel, NormalisedInbound } from "@/domain/channels/types";
import { planInbound } from "@/domain/ledger/inbound";
import { changedOnMarketplace } from "@/domain/listings/own-fields";
import { priceFor, ruleFrom } from "@/domain/pricing/rules";
import { withContext } from "@/lib/log";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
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

async function skuForOrderLine(workspaceId: string, saleKey: string): Promise<string | null> {
  const rows = await db()<{ sku_id: string }[]>`
    select sku_id from public.ledger_events where workspace_id = ${workspaceId} and idempotency_key = ${saleKey} limit 1`;
  return rows[0]?.sku_id ?? null;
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
      case "auth_revoked":
        await setAccountStatus(account.id, "auth_revoked", "channel reported revocation");
        await raiseIncident({
          workspaceId: account.workspace_id,
          kind: "auth_revoked",
          severity: 1,
          channelAccountId: account.id,
        });
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          level: "error",
          message: `${label} revoked access. Reconnect it to resume syncing.`,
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
              // A title or price the seller set here becomes this listing's own; Mastore edits skip it.
              const mastore = await mastoreValuesForListing(listing.id);
              const kept = changedOnMarketplace({
                channel,
                lastKnown: {
                  priceMinor: listing.price_minor === null ? null : Number(listing.price_minor),
                  title: listing.title_snapshot,
                },
                live: { priceMinor: snap.value.priceMinor, title: snap.value.title },
                ...(mastore
                  ? {
                      mastore: {
                        title: mastore.title,
                        priceMinor: priceFor(mastore.basePriceMinor, ruleFrom(mastore.accountDefaults)),
                      },
                    }
                  : {}),
              }).filter((f) => !(listing.own_fields ?? []).includes(f));
              if (kept.length > 0) {
                await addOwnFields(listing.id, kept);
                await logActivity({
                  workspaceId: account.workspace_id,
                  channelAccountId: account.id,
                  skuId: listing.sku_id,
                  message: `${label}: ${kept.join(" and ")} changed on ${label}. Only ${label} has it; your other marketplaces are unchanged.`,
                  context: { kept, source },
                });
              }
              if (snap.value.priceMinor > 0 || snap.value.title) {
                await recordListingDetails(listing.id, {
                  ...(snap.value.title ? { title: snap.value.title } : {}),
                  ...(snap.value.priceMinor > 0 ? { priceMinor: snap.value.priceMinor } : {}),
                });
              }
            }
          }
        }
        if (status === "ended" && listing.status !== "ended") {
          await recordListingStatus(listing.id, "ended");
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId: listing.sku_id,
            message: `${label}: listing ${listing.title_snapshot ?? plan.externalListingId} was ended on ${label}.`,
          });
        }
        if (quantity !== undefined) {
          await recordRemoteQuantity(listing.id, quantity);
          if (listing.managed && listing.sku_id && status !== "ended") {
            const onHand = await currentOnHand(listing.sku_id);
            if (quantity !== onHand) {
              const result = await applyLedgerEvent({
                workspaceId: account.workspace_id,
                skuId: listing.sku_id,
                kind: "manual_adjust",
                quantityDelta: quantity - onHand,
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
                  message: `${label}: quantity changed on ${label} to ${quantity}. Stock now ${result.on_hand}, ${result.job_ids.length} other channel${result.job_ids.length === 1 ? "" : "s"} updated.`,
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
            await raiseIncident({
              workspaceId: account.workspace_id,
              kind: "unmatched_sale",
              severity: 2,
              channelAccountId: account.id,
              details: {
                external_order_id: plan.externalOrderId,
                external_line_id: plan.externalLineId,
                external_listing_id: plan.externalListingId,
                source,
              },
            });
            await logActivity({
              workspaceId: account.workspace_id,
              channelAccountId: account.id,
              level: "warn",
              message: `${label}: a sale came in for listing ${plan.externalListingId ?? "unknown"} that is not linked to a SKU. Stock elsewhere was not changed.`,
              context: { external_order_id: plan.externalOrderId },
            });
          }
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
              message: `${label}: ${plan.quantityDelta} item${plan.quantityDelta === 1 ? "" : "s"} returned on order ${plan.externalOrderId}. Check it and choose whether to put it back on sale (Returns).`,
            });
          } else summary.duplicates++;
          continue;
        }
        const result = await applyLedgerEvent({
          workspaceId: account.workspace_id,
          skuId,
          kind: plan.kind,
          quantityDelta: plan.quantityDelta,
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
        const verb = plan.kind === "sale" ? "sold" : plan.kind === "cancellation" ? "cancelled" : "returned";
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          skuId,
          message: `${label}: ${Math.abs(plan.quantityDelta)} ${verb}, stock now ${result.on_hand}. ${result.job_ids.length} channel update${result.job_ids.length === 1 ? "" : "s"} queued.`,
          context: { event_seq: result.event_seq, external_order_id: plan.externalOrderId, source },
        });
        if (result.incident_id) {
          summary.oversells++;
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId,
            level: "error",
            message: `Oversell: ${label} sold an item that was already out of stock. Check the order and refund if needed.`,
            context: { incident_id: result.incident_id, external_order_id: plan.externalOrderId },
          });
        }
      }
    }
  }
  summary.jobsRequested = (await requestPushesOrRun(jobIds)).sent;
  log.info({ ...summary, source }, "inbound processed");
  return summary;
}
