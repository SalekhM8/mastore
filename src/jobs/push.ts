import { finalizeCreatedListing } from "@/db/catalogue";
import { touchAccount } from "@/db/channel-accounts";
import { db } from "@/db/client";
import {
  addOwnFields,
  getListing,
  itemTypeForSku,
  recordListingDetails,
  recordListingReview,
  recordPushApplied,
  setListingError,
  skuLastEventSeq,
  toListingRef,
} from "@/db/listings";
import { getConnectorSwitch, logActivity, productTitleForSku, raiseIncident, resolveIncidents } from "@/db/ops";
import {
  claimPushJob,
  deferPushJob,
  duePushJobIds,
  enqueueStockJob,
  finishPushJob,
  markSuperseded,
  PUBLISH_WAIT_MS,
  publishInFlight,
  revivePublish,
} from "@/db/push-jobs";
import { syncStopped } from "@/db/sync-stop";
import type { Channel, PushResult } from "@/domain/channels/types";
import { bufferFor, shownQuantity } from "@/domain/ledger/buffer";
import { changedOnMarketplace, fieldsTouched, type OwnField, withoutOwn } from "@/domain/listings/own-fields";
import { notification } from "@/domain/notifications";
import { decideTransition, isSuperseded } from "@/domain/push/retry";
import { withContext } from "@/lib/log";
import { reportSignInLost } from "./alerts";
import { pushNotify } from "./app-notify";
import { EVENTS, inngest, PushRequestedData } from "./client";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";

/**
 * Outbound push queue. One Inngest function per channel with its own concurrency and throttle,
 * all sharing runPushJob(). See docs/reliability-and-operations.md section 3.
 */

export type PushOutcome =
  | {
      outcome: "skipped";
      reason: "kill_switch" | "not_claimable" | "no_connector" | "no_credentials" | "sync_stopped" | "publishing";
    }
  | { outcome: "superseded" }
  | { outcome: "succeeded" }
  | { outcome: "failed"; nextAttemptAt: string }
  | { outcome: "dead"; sideEffect: string };

export async function runPushJob(
  channel: Channel,
  jobId: string,
  now: () => Date = () => new Date(),
): Promise<PushOutcome> {
  const log = withContext({ jobId, channel });
  const sw = await getConnectorSwitch(channel);
  if (!sw.push_enabled) {
    log.warn("push kill switch is on; leaving job queued");
    return { outcome: "skipped", reason: "kill_switch" };
  }
  const connector = getConnector(channel);
  if (!connector) return { outcome: "skipped", reason: "no_connector" };

  const job = await claimPushJob(jobId);
  if (!job) return { outcome: "skipped", reason: "not_claimable" };
  if (await syncStopped(job.workspace_id)) {
    // Sync is off until the workspace has a plan again; the job waits, then catches the shop up.
    await deferPushJob(jobId, 3_600_000);
    return { outcome: "skipped", reason: "sync_stopped" };
  }
  const jlog = log.child({
    workspaceId: job.workspace_id,
    channelAccountId: job.channel_account_id,
    kind: job.kind,
    attempt: job.attempts,
  });

  const listing = await getListing(job.channel_listing_id);
  if (!listing?.sku_id) {
    await finishPushJob(jobId, {
      status: "dead",
      error: { kind: "terminal", message: "Listing is no longer linked to a SKU.", attempt: job.attempts },
      sideEffect: "none",
    });
    return { outcome: "dead", sideEffect: "none" };
  }

  // A listing still being published isn't on the marketplace yet. A stock change made meanwhile goes
  // out with the publish when the publish is still waiting (it is queued again and sends the count at
  // the time it runs). When the publish is already under way, its count may be from before the change,
  // so the change waits and goes once the listing is live.
  if (listing.external_listing_id.startsWith("pending:") && job.kind !== "listing_create") {
    if (await publishInFlight(listing.id)) {
      await deferPushJob(jobId, PUBLISH_WAIT_MS);
      jlog.info("stock change waits for the publish under way");
      return { outcome: "skipped", reason: "publishing" };
    }
    await markSuperseded(jobId);
    const publish = await revivePublish(listing.id);
    jlog.info({ revived: publish !== null }, "stock change for a listing still publishing; publish carries it");
    if (publish) await requestPushesOrRun([publish]);
    return { outcome: "superseded" };
  }

  // Ordering: never apply an older quantity after a newer one. A publish is never stale: it sends the
  // count as it is now (below), so a stock change made while it waited can't strand the listing.
  const lastSeq = await skuLastEventSeq(listing.sku_id);
  if (job.kind !== "listing_create" && isSuperseded(Number(job.ledger_seq), lastSeq)) {
    await markSuperseded(jobId);
    jlog.info({ jobSeq: job.ledger_seq, lastSeq }, "job superseded by a newer ledger event");
    return { outcome: "superseded" };
  }

  const loaded = await loadFreshAccount(channel, job.channel_account_id);
  if (!loaded.ok && loaded.reason === "refresh_failed" && loaded.result) {
    // Treat a failed refresh exactly like the channel rejecting the call.
    const transition = decideTransition(loaded.result, job.attempts, now());
    await finishPushJob(jobId, transition);
    if (transition.status === "dead" && transition.sideEffect === "account_auth_revoked") {
      await reportSignInLost({
        workspaceId: job.workspace_id,
        channelAccountId: job.channel_account_id,
        channel,
        detail: transition.error.message,
        jobId,
      });
      return { outcome: "dead", sideEffect: "account_auth_revoked" };
    }
    return transition.status === "failed"
      ? { outcome: "failed", nextAttemptAt: transition.nextAttemptAt.toISOString() }
      : { outcome: "dead", sideEffect: "none" };
  }
  if (!loaded.ok) {
    await finishPushJob(jobId, {
      status: "dead",
      error: { kind: "auth_revoked", message: "No credentials stored for this account.", attempt: job.attempts },
      sideEffect: "account_auth_revoked",
    });
    // No sign-in stored at all: the same as the marketplace refusing it, and the seller is told the same way.
    await reportSignInLost({
      workspaceId: job.workspace_id,
      channelAccountId: job.channel_account_id,
      channel,
      detail: "no credentials",
      jobId,
    });
    return { outcome: "dead", sideEffect: "account_auth_revoked" };
  }

  const started = Date.now();
  let result: PushResult<unknown> | undefined;
  const account = loaded.context;
  const ref = toListingRef(listing);
  // Mastore's real count, and what this shop is sent once its hold-back is taken off.
  const real = job.kind === "listing_create" ? await onHandNow(listing.sku_id) : (job.desired.quantity ?? 0);
  if (job.kind === "listing_create" && real <= 0 && (job.desired.quantity ?? 0) > 0) {
    // It sold out elsewhere while the publish waited: listing it now would offer what isn't there. The
    // marketplace never saw it, so this is not a refusal: the product just offers Publish again.
    const message =
      "It sold out before it went live, so it wasn't published. Publish it again once it's back in stock.";
    await markSuperseded(jobId);
    await setListingError(listing.id, { kind: "terminal", code: "sold_out_before_publish", message });
    await logActivity({
      workspaceId: job.workspace_id,
      channelAccountId: job.channel_account_id,
      skuId: listing.sku_id,
      message: `${CHANNEL_LABEL[channel]}: ${(await productTitleForSku(listing.sku_id)) ?? "the item"} sold out before it went live, so it wasn't published there.`,
      context: { job_id: jobId },
    });
    return { outcome: "superseded" };
  }
  const held = bufferFor(channel, account.settings.defaults as Record<string, unknown> | undefined);
  const quantity = shownQuantity(real, held, await itemTypeForSku(listing.sku_id));
  if (result === undefined)
    switch (job.kind) {
      case "stock":
      case "relist":
        result = await connector.pushStock(account, ref, quantity);
        break;
      case "delist":
        result = await connector.delist(account, ref);
        break;
      case "price":
        result = await connector.pushPrice(account, ref, job.desired.price_minor ?? 0);
        break;
      case "listing_update": {
        // Fields this listing keeps as its own are never sent, unless the seller set this listing's own
        // value in Mastore itself (desired.explicit): that is the value it should have.
        const explicit = new Set(((job.desired as { explicit?: string[] }).explicit ?? []) as string[]);
        let changes = withoutOwn(
          (job.desired.changes ?? {}) as Record<string, unknown>,
          (listing.own_fields ?? []).filter((f) => !explicit.has(f)),
        );
        // A title or price the seller changed on the marketplace since Mastore last knew it becomes the
        // listing's own, rather than being overwritten. Webhooks catch most of these; this read catches
        // marketplaces without listing webhooks (Etsy, Amazon) and missed notifications.
        const checkable: OwnField[] = fieldsTouched(changes).filter((f) => f !== "description" && !explicit.has(f));
        if (checkable.length > 0 && connector.snapshotListing) {
          const snap = await connector.snapshotListing(account, ref);
          if (snap.kind === "ok" && snap.value.status !== "ended") {
            const kept = changedOnMarketplace({
              channel,
              lastKnown: {
                priceMinor: listing.price_minor === null ? null : Number(listing.price_minor),
                title: listing.title_snapshot,
              },
              live: { priceMinor: snap.value.priceMinor, title: snap.value.title },
              mastore: {
                ...(typeof changes.priceMinor === "number" ? { priceMinor: changes.priceMinor } : {}),
                ...(typeof changes.title === "string" ? { title: changes.title } : {}),
              },
            }).filter((f) => checkable.includes(f));
            if (kept.length > 0) {
              await addOwnFields(listing.id, kept);
              await recordListingDetails(listing.id, {
                ...(kept.includes("title") ? { title: snap.value.title } : {}),
                ...(kept.includes("price") ? { priceMinor: snap.value.priceMinor } : {}),
              });
              changes = withoutOwn(changes, kept);
              await logActivity({
                workspaceId: job.workspace_id,
                channelAccountId: job.channel_account_id,
                skuId: listing.sku_id,
                message: `${CHANNEL_LABEL[channel]}: kept the ${kept.join(" and ")} you set on ${CHANNEL_LABEL[channel]}. Mastore leaves it alone until you choose ${kept.map((f) => `"Use the product's ${f}"`).join(" or ")} on the product page.`,
                context: { job_id: jobId, kept },
              });
            }
          }
        }
        if (Object.keys(changes).length === 0) {
          result = { kind: "ok", value: undefined };
          break;
        }
        result = await connector.updateListing(account, ref, changes);
        if (result.kind === "ok") {
          await recordListingDetails(listing.id, {
            ...(typeof changes.title === "string" ? { title: changes.title } : {}),
            ...(typeof changes.priceMinor === "number" ? { priceMinor: changes.priceMinor } : {}),
          });
          // The marketplace re-checks a listing it had flagged; its old reason no longer applies.
          if ((listing.channel_payload as { review?: { state?: string } } | null)?.review?.state === "problem")
            await recordListingReview(listing.id, { state: "processing" });
        }
        break;
      }
      case "listing_create": {
        const draft = job.desired.draft as { quantity?: number } | undefined;
        const created = await connector.createListing(
          account,
          draft && typeof draft.quantity === "number" ? { ...draft, quantity } : job.desired.draft,
        );
        if (created.kind === "ok") {
          const live = await finalizeCreatedListing({
            listingId: listing.id,
            externalListingId: created.value.externalListingId,
            externalIds: created.value.externalIds,
            ledgerSeq: Math.max(Number(job.ledger_seq), lastSeq),
            quantity,
          });
          if (!live) {
            // Its product was removed while it was being published: end it there too.
            const end = await enqueueStockJob({
              workspaceId: job.workspace_id,
              channelAccountId: job.channel_account_id,
              channelListingId: listing.id,
              quantity: 0,
              ledgerSeq: lastSeq,
              priority: 0,
              kind: "delist",
              reason: "removed",
            });
            await requestPushesOrRun([end]);
          }
          if (created.value.processing) await recordListingReview(listing.id, { state: "processing" });
        }
        result = created;
        break;
      }
      default:
        result = { kind: "terminal", code: "unsupported_job", messageForSeller: `${job.kind} is not supported yet.` };
    }
  const durationMs = Date.now() - started;
  const transition = decideTransition(result, job.attempts, now());
  await finishPushJob(jobId, transition);
  const label = CHANNEL_LABEL[channel];
  const title = (await productTitleForSku(listing.sku_id)) ?? listing.title_snapshot ?? listing.external_listing_id;

  switch (transition.status) {
    case "succeeded": {
      // Recorded as what the shop was sent (after its hold-back), which is what the listing check
      // compares the live number with. A price or details update leaves the recorded quantity alone.
      const sent =
        job.kind === "delist"
          ? 0
          : job.kind === "price" || job.kind === "listing_update"
            ? Number(listing.pushed_quantity ?? quantity)
            : quantity;
      await recordPushApplied({
        listingId: listing.id,
        ledgerSeq: Number(job.ledger_seq),
        quantity: sent,
        kind: job.kind,
      });
      await touchAccount(job.channel_account_id, "outbound");
      // A later update that landed means an earlier one that stopped no longer matters.
      await resolveIncidents({ workspaceId: job.workspace_id, kind: "push_dead", channelListingId: listing.id });
      // The shop took an update, so its sign-in works: a "reconnect" notice from before is out of date.
      await resolveIncidents({
        workspaceId: job.workspace_id,
        kind: "auth_revoked",
        channelAccountId: job.channel_account_id,
      });
      // What the shop shows: the real count less its hold-back, which the seller set on purpose.
      const heldBack = real - quantity;
      const shown = `${quantity}${heldBack > 0 ? ` (${heldBack} held back)` : ""}`;
      const lag = channel === "amazon" ? " Amazon can take up to 15 minutes to show it." : "";
      await logActivity({
        workspaceId: job.workspace_id,
        channelAccountId: job.channel_account_id,
        skuId: listing.sku_id,
        message:
          job.kind === "delist"
            ? (job.desired as { reason?: string }).reason === "removed"
              ? `${label}: ${title} ended because you removed it from Mastore.`
              : (job.desired as { reason?: string }).reason === "ended_by_seller"
                ? `${label}: ${title} ended. Stock in Mastore is unchanged; publish it again from the product page any time.`
                : `${label}: ${title} ended after stock reached 0.`
            : job.kind === "listing_create"
              ? `${label}: ${title} listed with quantity ${shown}.${lag}`
              : job.kind === "listing_update"
                ? `${label}: ${title} details updated.`
                : `${label}: ${title} set to ${shown}.${lag}`,
        context: { job_id: jobId, kind: job.kind, quantity: real, shown: quantity, duration_ms: durationMs },
      });
      jlog.info({ durationMs }, "push succeeded");
      return { outcome: "succeeded" };
    }
    case "failed":
      jlog.warn({ durationMs, error: transition.error }, "push failed, will retry");
      return { outcome: "failed", nextAttemptAt: transition.nextAttemptAt.toISOString() };
    case "dead": {
      jlog.error({ durationMs, error: transition.error, sideEffect: transition.sideEffect }, "push dead");
      if (transition.sideEffect === "account_auth_revoked") {
        await reportSignInLost({
          workspaceId: job.workspace_id,
          channelAccountId: job.channel_account_id,
          channel,
          detail: transition.error.message,
          jobId,
        });
      } else if (transition.sideEffect === "listing_error") {
        await setListingError(listing.id, transition.error);
        const incident = await raiseIncident({
          workspaceId: job.workspace_id,
          kind: "push_dead",
          severity: 2,
          skuId: listing.sku_id,
          channelAccountId: job.channel_account_id,
          channelListingId: listing.id,
          details: { job_id: jobId, error: transition.error, kind: job.kind },
        });
        if (incident.fresh) {
          await logActivity({
            workspaceId: job.workspace_id,
            channelAccountId: job.channel_account_id,
            skuId: listing.sku_id,
            level: "error",
            message: `${label} turned down the update for ${title}: ${sentence(transition.error.message)} Fix it on the product, then press Retry on Updates.`,
            context: { job_id: jobId },
          });
          await pushNotify(job.workspace_id, notification.updateStopped({ marketplace: label, title }));
        }
      } else {
        const incident = await raiseIncident({
          workspaceId: job.workspace_id,
          kind: "push_dead",
          severity: 2,
          skuId: listing.sku_id,
          channelAccountId: job.channel_account_id,
          channelListingId: listing.id,
          details: { job_id: jobId, error: transition.error, kind: job.kind },
        });
        if (incident.fresh) {
          await logActivity({
            workspaceId: job.workspace_id,
            channelAccountId: job.channel_account_id,
            skuId: listing.sku_id,
            level: "error",
            message: `${label} did not answer after ${transition.error.attempt} tries, so the update for ${title} has stopped. Press Retry on Updates when ${label} is working again.`,
            context: { job_id: jobId },
          });
          await pushNotify(job.workspace_id, notification.updateStopped({ marketplace: label, title }));
        }
      }
      // A publish that can never finish must not leave the listing on "Publishing…": mark it failed with the
      // reason, so the seller sees why and can publish again once it is fixed.
      if (job.kind === "listing_create" && transition.sideEffect !== "listing_error") {
        await setListingError(listing.id, transition.error);
      }
      return { outcome: "dead", sideEffect: transition.sideEffect };
    }
  }
}

/** The marketplace's own words, ending in a full stop so the next sentence reads on. */
function sentence(m: string): string {
  const t = m.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Emit push.requested for a set of job ids (after apply_ledger_event or a reconcile enqueue). */
export async function requestPushes(jobIds: readonly string[]): Promise<number> {
  if (jobIds.length === 0) return 0;
  const rows = await db()<{ id: string; channel: Channel; channel_account_id: string }[]>`
    select j.id, a.channel, j.channel_account_id
    from public.push_jobs j join public.channel_accounts a on a.id = j.channel_account_id
    where j.id = any(${jobIds as string[]}::uuid[])`;
  if (rows.length === 0) return 0;
  try {
    await inngest.send(
      rows.map((r) => ({
        name: EVENTS.pushRequested,
        data: { jobId: r.id, channel: r.channel, channelAccountId: r.channel_account_id } satisfies PushRequestedData,
      })),
    );
  } catch (e) {
    // The jobs are already in the outbox; the per-channel sweeper re-emits them within a minute.
    withContext({}).warn({ err: e, count: rows.length }, "inngest send failed; sweeper will pick the jobs up");
    return 0;
  }
  return rows.length;
}

/**
 * Emit push events, and when the job runner is unreachable (local development without it),
 * run the jobs inline so the seller still sees the result.
 */
export async function requestPushesOrRun(jobIds: readonly string[]): Promise<{ sent: number; ran: number }> {
  if (jobIds.length === 0) return { sent: 0, ran: 0 };
  const sent = await requestPushes(jobIds);
  if (sent > 0) return { sent, ran: 0 };
  const rows = await db()<{ id: string; channel: Channel }[]>`
    select j.id, a.channel from public.push_jobs j join public.channel_accounts a on a.id = j.channel_account_id
    where j.id = any(${jobIds as string[]}::uuid[]) and j.status in ('queued','failed')`;
  for (const r of rows) await runPushJob(r.channel, r.id);
  return { sent: 0, ran: rows.length };
}

interface ChannelLimits {
  concurrency: number;
  throttle: { limit: number; period: `${number}s` | `${number}m` | `${number}h`; burst?: number };
  /** Etsy limits per app, everyone else per seller account. */
  scope: "account" | "app";
}

/** From docs/reliability-and-operations.md section 3. */
export const CHANNEL_LIMITS: Record<Channel, ChannelLimits> = {
  ebay: { concurrency: 2, throttle: { limit: 20, period: "10s" }, scope: "account" },
  amazon: { concurrency: 1, throttle: { limit: 4, period: "1s", burst: 5 }, scope: "account" },
  tiktok: { concurrency: 1, throttle: { limit: 1, period: "1s" }, scope: "account" },
  depop: { concurrency: 2, throttle: { limit: 10, period: "1s" }, scope: "account" },
  etsy: { concurrency: 2, throttle: { limit: 8, period: "1s" }, scope: "app" },
  onbuy: { concurrency: 1, throttle: { limit: 200, period: "1h" }, scope: "account" },
  vinted: { concurrency: 1, throttle: { limit: 2, period: "1s" }, scope: "account" },
  storefront: { concurrency: 4, throttle: { limit: 50, period: "1s" }, scope: "account" },
};

export function makePushFunction(channel: Channel) {
  const limits = CHANNEL_LIMITS[channel];
  const key = limits.scope === "account" ? "event.data.channelAccountId" : `"${channel}"`;
  return inngest.createFunction(
    {
      id: `push-${channel}`,
      triggers: [{ event: EVENTS.pushRequested, if: `event.data.channel == "${channel}"` }],
      concurrency: { key, limit: limits.concurrency },
      throttle: {
        key,
        limit: limits.throttle.limit,
        period: limits.throttle.period,
        ...(limits.throttle.burst ? { burst: limits.throttle.burst } : {}),
      },
      // Retries live in the database (attempts, next_attempt_at) so the seller can see them.
      retries: 0,
    },
    async ({ event, step }) => {
      const data = PushRequestedData.parse(event.data);
      return step.run("push", () => runPushJob(channel, data.jobId));
    },
  );
}

/** Every minute: re-emit any due job (retries, missed events, jobs deferred by a kill switch). */
export function makePushSweeper(channel: Channel) {
  return inngest.createFunction(
    { id: `push-sweep-${channel}`, triggers: [{ cron: "* * * * *" }], retries: 0 },
    async ({ step }) => {
      const due = await step.run("find-due", () => duePushJobIds(channel));
      if (due.length === 0) return { sent: 0 };
      await step.sendEvent(
        "emit",
        due.map((j) => ({
          name: EVENTS.pushRequested,
          data: { jobId: j.id, channel, channelAccountId: j.channel_account_id } satisfies PushRequestedData,
        })),
      );
      return { sent: due.length };
    },
  );
}

/** Mastore's count for a SKU as it is now, for a publish that may have waited behind a stock change. */
async function onHandNow(skuId: string): Promise<number> {
  const rows = await db()<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${skuId}`;
  return Math.max(0, Number(rows[0]?.on_hand ?? 0));
}
