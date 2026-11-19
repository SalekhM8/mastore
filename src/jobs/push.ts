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
  pushJobFacts,
  revivePublish,
  shopsWithDuePushJobs,
} from "@/db/push-jobs";
import { syncStopped } from "@/db/sync-stop";
import type { Channel, PushResult } from "@/domain/channels/types";
import { bufferFor, shownQuantity } from "@/domain/ledger/buffer";
import { changedOnMarketplace, fieldsTouched, type OwnField, withoutOwn } from "@/domain/listings/own-fields";
import { notification } from "@/domain/notifications";
import { decideTransition, isSuperseded } from "@/domain/push/retry";
import { withContext } from "@/lib/log";
import { recordUsage } from "@/lib/usage";
import { reportSignInLost } from "./alerts";
import { pushNotify } from "./app-notify";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { runSoon, sleep, withLease } from "./runner";

/**
 * Outbound push queue: push_jobs rows, sent by drainPushes() in one lane per shop at its
 * marketplace's pace, all through runPushJob(). See docs/reliability-and-operations.md section 3.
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
  const outcome = await runPushJobInner(channel, jobId, now);
  // Count the marketplace's final answer (accepted, or given up on), never a retry in between.
  // Counting reads the finished job and cannot change what happened to it.
  if (outcome.outcome === "succeeded" || outcome.outcome === "dead") {
    try {
      const job = await pushJobFacts(jobId);
      if (job) {
        recordUsage({ workspaceId: job.workspace_id }, "marketplace_answered", {
          marketplace: channel,
          asked: job.kind,
          accepted: outcome.outcome === "succeeded",
          gave_up_because: outcome.outcome === "dead" ? outcome.sideEffect : null,
        });
      }
    } catch {
      // Usage counts are never worth failing a push run over.
    }
  }
  return outcome;
}

async function runPushJobInner(channel: Channel, jobId: string, now: () => Date): Promise<PushOutcome> {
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
        // Published here before and ended: the shop may still hold that product (Shopify archives it,
        // WooCommerce drafts it). Its old id lets the connector bring that one back rather than clash on the SKU.
        const previous = (listing.channel_payload as { previous_listing_id?: unknown } | null)?.previous_listing_id;
        const withPrevious =
          draft && typeof previous === "string" && !previous.startsWith("pending:")
            ? { ...draft, previousListingId: previous }
            : draft;
        const created = await connector.createListing(
          account,
          withPrevious && typeof withPrevious.quantity === "number" ? { ...withPrevious, quantity } : withPrevious,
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

/**
 * Sends queued jobs now: after the response when there is one (the seller's stock change, a sale),
 * inline otherwise. Each shop's lane works through its due jobs in order, at its marketplace's pace.
 * Jobs are rows already, so if this never runs the job runner's tick sends them within a minute.
 */
export async function requestPushes(jobIds: readonly string[]): Promise<number> {
  return (await requestPushesOrRun(jobIds)).sent;
}

/** requestPushes, reporting whether the jobs went after the response or ran here. */
export async function requestPushesOrRun(jobIds: readonly string[]): Promise<{ sent: number; ran: number }> {
  if (jobIds.length === 0) return { sent: 0, ran: 0 };
  const rows = await db()<{ channel_account_id: string }[]>`
    select distinct channel_account_id from public.push_jobs where id = any(${jobIds as string[]}::uuid[])`;
  if (rows.length === 0) return { sent: 0, ran: 0 };
  const how = await runSoon("push", () => drainPushes({ accountIds: rows.map((r) => r.channel_account_id) }));
  return how === "queued" ? { sent: jobIds.length, ran: 0 } : { sent: 0, ran: jobIds.length };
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
  // Wix publishes no limits; sellers report throttling from about 200 calls a minute. One update can
  // take three calls, so this stays well under.
  storefront: { concurrency: 1, throttle: { limit: 1, period: "1s" }, scope: "account" },
  // Shopify meters GraphQL by query cost per store (a bucket refilling at 100 points a second on
  // standard plans). A stock update is a read and a write of about 10 points each: 2 a second is far under.
  shopify: { concurrency: 1, throttle: { limit: 2, period: "1s" }, scope: "account" },
  // A WooCommerce store is the seller's own WordPress server, often on shared hosting. One at a time.
  woocommerce: { concurrency: 1, throttle: { limit: 1, period: "1s" }, scope: "account" },
};

const PERIOD_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

/** The gap between two jobs in one lane that keeps it inside the marketplace's throttle. */
export function laneGapMs(channel: Channel): number {
  const { limit, period } = CHANNEL_LIMITS[channel].throttle;
  const n = Number(period.slice(0, -1));
  return Math.ceil((n * PERIOD_MS[period.slice(-1) as keyof typeof PERIOD_MS]) / limit);
}

/** How long one lane keeps sending before it hands over to the next tick. */
const LANE_BUDGET_MS = 50_000;
/** Jobs read per round; a lane reads again until nothing is due, so new jobs join the same run. */
const LANE_BATCH = 25;

/**
 * Sends due push jobs. One lane per shop (per app for Etsy, which limits the app), run side by side;
 * within a lane jobs go one at a time, no faster than the marketplace allows, most urgent first. A
 * lane is leased, so a sale's own run and the minute tick never send to the same shop at once.
 * Only the given shops when `accountIds` is set.
 */
export async function drainPushes(
  opts: { accountIds?: readonly string[]; budgetMs?: number } = {},
): Promise<{ lanes: number; sent: number; busy: number }> {
  const shops = await shopsWithDuePushJobs(opts.accountIds ?? null);
  const lanes = new Map<string, { channel: Channel; accountId: string | null }>();
  for (const s of shops) {
    const app = CHANNEL_LIMITS[s.channel].scope === "app";
    const key = app ? `push:${s.channel}` : `push:${s.channel_account_id}`;
    lanes.set(key, { channel: s.channel, accountId: app ? null : s.channel_account_id });
  }
  const budget = opts.budgetMs ?? LANE_BUDGET_MS;
  const results = await Promise.all(
    [...lanes].map(([key, lane]) =>
      withLease(key, budget + 60_000, () => runLane(lane.channel, lane.accountId, budget)).catch((e) => {
        withContext({ channel: lane.channel }).error({ err: e, lane: key }, "push lane stopped");
        return { ran: true as const, value: 0 };
      }),
    ),
  );
  return {
    lanes: lanes.size,
    sent: results.reduce((n, r) => n + (r.ran ? r.value : 0), 0),
    busy: results.filter((r) => !r.ran).length,
  };
}

async function runLane(channel: Channel, accountId: string | null, budgetMs: number): Promise<number> {
  const gap = laneGapMs(channel);
  const deadline = Date.now() + budgetMs;
  // A job skipped this run (kill switch, sync stopped) is not tried again until the next tick.
  const tried = new Set<string>();
  let last = 0;
  let sent = 0;
  while (Date.now() < deadline) {
    const due = (await duePushJobIds(channel, LANE_BATCH, accountId)).filter((j) => !tried.has(j.id));
    if (due.length === 0) break;
    for (const j of due) {
      if (Date.now() >= deadline) break;
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      tried.add(j.id);
      await runPushJob(channel, j.id);
      sent++;
    }
  }
  return sent;
}

/** Mastore's count for a SKU as it is now, for a publish that may have waited behind a stock change. */
async function onHandNow(skuId: string): Promise<number> {
  const rows = await db()<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${skuId}`;
  return Math.max(0, Number(rows[0]?.on_hand ?? 0));
}
