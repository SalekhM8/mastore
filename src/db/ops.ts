import type { Channel } from "@/domain/channels/types";
import { db, json } from "./client";
import { countStoppedUpdates } from "./push-jobs";

/** Seller-facing activity feed. Plain English, no PII, no secrets. */
export async function logActivity(input: {
  workspaceId: string;
  message: string;
  level?: "info" | "warn" | "error";
  channelAccountId?: string | null;
  skuId?: string | null;
  context?: Record<string, unknown>;
  /** The person who did it, shown as "by …" on the dashboard when a workspace has a team. */
  actorUserId?: string | null;
}): Promise<void> {
  const sql = db();
  const context = input.actorUserId ? { ...input.context, actor_user_id: input.actorUserId } : (input.context ?? {});
  await sql`
    insert into public.activity_log (workspace_id, channel_account_id, sku_id, level, message, context)
    values (${input.workspaceId}, ${input.channelAccountId ?? null}, ${input.skuId ?? null}, ${input.level ?? "info"}, ${input.message}, ${json(sql, context)})`;
}

export type IncidentKind =
  | "oversell"
  | "push_dead"
  | "auth_revoked"
  | "drift"
  | "webhook_signature_failed"
  | "unmatched_sale";

/** How long a problem the seller dismissed stays quiet if the same thing happens again. */
const DISMISSED_QUIET_HOURS = 24;

/**
 * One problem per cause: a second occurrence of the same kind on the same shop, listing and key
 * (an unmatched sale's marketplace listing, say) counts against the open row instead of adding a
 * new one. `fresh` is false for a repeat, so callers log the activity line and email only once.
 * A problem the seller dismissed stays quiet for a day if it happens again.
 */
export async function raiseIncident(input: {
  workspaceId: string;
  kind: IncidentKind;
  severity?: 1 | 2 | 3 | 4;
  skuId?: string | null;
  channelAccountId?: string | null;
  channelListingId?: string | null;
  /** What makes two occurrences the same problem, beyond kind, shop and listing. */
  key?: string | null;
  details?: Record<string, unknown>;
}): Promise<{ id: string; fresh: boolean }> {
  const key = input.key ?? null;
  const account = input.channelAccountId ?? null;
  const listing = input.channelListingId ?? null;
  const details = input.details ?? {};
  return db().begin(async (sql) => {
    // Two jobs reporting the same cause at once must not both insert.
    await sql`select pg_advisory_xact_lock(hashtext(${`incident:${input.workspaceId}:${input.kind}:${account}:${listing}:${key}`}))`;
    const existing = await sql<{ id: string }[]>`
      select id from public.incidents
      where workspace_id = ${input.workspaceId} and kind = ${input.kind}
        and channel_account_id is not distinct from ${account}::uuid
        and channel_listing_id is not distinct from ${listing}::uuid
        and (details->>'key') is not distinct from ${key}::text
        and (status <> 'resolved'
             or (details ? 'dismissed_at' and resolved_at > now() - make_interval(hours => ${DISMISSED_QUIET_HOURS})))
      order by created_at desc limit 1`;
    const now = new Date().toISOString();
    if (existing[0]) {
      await sql`
        update public.incidents
        set details = details || ${json(sql, details)}
                      || jsonb_build_object('count', coalesce((details->>'count')::int, 1) + 1, 'last_seen_at', ${now}::text)
        where id = ${existing[0].id}`;
      return { id: existing[0].id, fresh: false };
    }
    const rows = await sql<{ id: string }[]>`
      insert into public.incidents (workspace_id, kind, severity, sku_id, channel_account_id, channel_listing_id, details)
      values (${input.workspaceId}, ${input.kind}, ${input.severity ?? 2}, ${input.skuId ?? null}, ${account}, ${listing},
              ${json(sql, { ...details, ...(key ? { key } : {}), count: 1, last_seen_at: now })})
      returning id`;
    const row = rows[0];
    if (!row) throw new Error("raiseIncident returned no row");
    return { id: row.id, fresh: true };
  }) as Promise<{ id: string; fresh: boolean }>;
}

/** Closes problems whose cause has gone. Returns how many were closed. */
export async function resolveIncidents(input: {
  workspaceId: string;
  kind: IncidentKind;
  channelAccountId?: string;
  channelListingId?: string;
}): Promise<number> {
  const rows = await db()`
    update public.incidents set status = 'resolved', resolved_at = now()
    where workspace_id = ${input.workspaceId} and kind = ${input.kind} and status <> 'resolved'
      ${input.channelAccountId ? db()`and channel_account_id = ${input.channelAccountId}` : db()``}
      ${input.channelListingId ? db()`and channel_listing_id = ${input.channelListingId}` : db()``}
    returning id`;
  return rows.length;
}

/**
 * Closes unmatched-sale problems on one shop once the marketplace listing they name is linked to a
 * product in Mastore (by the import check or a fresh import).
 */
export async function resolveLinkedUnmatchedSales(workspaceId: string, channelAccountId: string): Promise<number> {
  const rows = await db()`
    update public.incidents i set status = 'resolved', resolved_at = now()
    where i.workspace_id = ${workspaceId} and i.channel_account_id = ${channelAccountId}
      and i.kind = 'unmatched_sale' and i.status <> 'resolved'
      and exists (
        select 1 from public.channel_listings l
        where l.channel_account_id = i.channel_account_id and l.sku_id is not null
          and l.external_listing_id = i.details->>'external_listing_id')
    returning i.id`;
  return rows.length;
}

/** The seller has dealt with it. Stays quiet for a day if the same thing happens again. */
export async function dismissIncident(workspaceId: string, incidentId: string): Promise<boolean> {
  const sql = db();
  // A disconnected marketplace closes by itself once it is connected again: it is never dismissed.
  const rows = await sql`
    update public.incidents
    set status = 'resolved', resolved_at = now(),
        details = details || jsonb_build_object('dismissed_at', now()::text)
    where id = ${incidentId} and workspace_id = ${workspaceId} and status <> 'resolved' and kind <> 'auth_revoked'
    returning id`;
  return rows.length > 0;
}

/** The workspace owner's address, for alerts. Service connection only; never logged. */
export async function ownerEmail(workspaceId: string): Promise<{ email: string; workspaceName: string } | null> {
  const rows = await db()<{ email: string | null; name: string }[]>`
    select w.name,
           (select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1) as email
    from public.workspaces w where w.id = ${workspaceId} and w.deleted_at is null`;
  const r = rows[0];
  return r?.email ? { email: r.email, workspaceName: r.name } : null;
}

export interface ConnectorSwitch {
  push_enabled: boolean;
  pull_enabled: boolean;
  webhooks_enabled: boolean;
}

export async function getConnectorSwitch(channel: Channel): Promise<ConnectorSwitch> {
  const rows = await db()<
    ConnectorSwitch[]
  >`select push_enabled, pull_enabled, webhooks_enabled from public.connector_switches where channel = ${channel}`;
  return rows[0] ?? { push_enabled: true, pull_enabled: true, webhooks_enabled: true };
}

export async function recordDeletionRequest(input: {
  channel: Channel;
  externalUserId: string;
  externalUsername?: string | null;
  webhookEventId?: string | null;
  workspaceIds: string[];
}): Promise<string> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    insert into public.deletion_requests (channel, external_user_id, workspace_ids, evidence)
    values (${input.channel}, ${input.externalUserId}, ${input.workspaceIds},
            ${json(sql, { username: input.externalUsername ?? null, webhook_event_id: input.webhookEventId ?? null })})
    returning id`;
  const row = rows[0];
  if (!row) throw new Error("recordDeletionRequest returned no row");
  return row.id;
}

/** A product's title for seller-facing lines, by SKU. Null when the SKU or product has gone. */
export async function productTitleForSku(skuId: string | null | undefined): Promise<string | null> {
  if (!skuId) return null;
  const rows = await db()<{ title: string }[]>`
    select p.title from public.skus s join public.products p on p.id = s.product_id where s.id = ${skuId}`;
  return rows[0]?.title ?? null;
}

export interface ProblemSummary {
  /** Shops that no longer accept Mastore's sign-in, by marketplace code. */
  disconnected: Channel[];
  /** Problems not yet resolved or dismissed, counted as the Dashboard counts them. */
  openProblems: number;
  /** Updates a marketplace refused that still matter, as Stopped updates counts them. */
  stoppedUpdates: number;
  /** Returns waiting for the seller to decide. */
  returnsWaiting: number;
  /** Items sold after they had sold out, in the period. */
  oversells: number;
}

/** What needs the seller, for the weekly email. Oversells are counted in [from, to). */
export async function problemSummary(workspaceId: string, from: Date, to: Date): Promise<ProblemSummary> {
  const rows = await db()<
    { disconnected: Channel[] | null; open_problems: number; returns_waiting: number; oversells: number }[]
  >`
    select
      (select array_agg(a.channel order by a.created_at) from public.channel_accounts a
        where a.workspace_id = ${workspaceId} and a.deleted_at is null and a.status = 'auth_revoked') as disconnected,
      (select count(*)::int from public.incidents i
        left join public.channel_accounts oa on oa.id = i.channel_account_id
        where i.workspace_id = ${workspaceId} and i.status <> 'resolved' and i.kind <> 'push_dead'
          and (i.channel_account_id is null or oa.deleted_at is null or i.kind in ('oversell', 'unmatched_sale'))) as open_problems,
      (select count(*)::int from public.return_requests r
        where r.workspace_id = ${workspaceId} and r.status = 'pending') as returns_waiting,
      (select count(*)::int from public.incidents i
        where i.workspace_id = ${workspaceId} and i.kind = 'oversell'
          and i.created_at >= ${from} and i.created_at < ${to}) as oversells`;
  const r = rows[0];
  return {
    disconnected: r?.disconnected ?? [],
    openProblems: r?.open_problems ?? 0,
    stoppedUpdates: await countStoppedUpdates(workspaceId),
    returnsWaiting: r?.returns_waiting ?? 0,
    oversells: r?.oversells ?? 0,
  };
}

export interface OpenProblem {
  id: string;
  kind: IncidentKind;
  severity: number;
  status: string;
  details: Record<string, unknown>;
  created_at: Date;
  channel: Channel | null;
  channel_account_id: string | null;
  account_name: string | null;
  product_id: string | null;
  product_title: string | null;
  listing_title: string | null;
  /** For a sale after selling out: the order, from the ledger event that raised it. */
  order_id: string | null;
}

/**
 * How many problems are open: what Dashboard, Home, Orders and the weekly email all show. A stopped
 * update (push_dead) is counted under Stopped updates instead, and a connection problem on a
 * marketplace since disconnected is not counted (disconnecting closes them; this covers any left
 * from before it did). An order problem (oversell, unmatched sale) still counts: it needs the seller.
 */
export async function countOpenProblems(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from public.incidents i
    left join public.channel_accounts a on a.id = i.channel_account_id
    where i.workspace_id = ${workspaceId} and i.status <> 'resolved' and i.kind <> 'push_dead'
      and (i.channel_account_id is null or a.deleted_at is null or i.kind in ('oversell', 'unmatched_sale'))`;
  return rows[0]?.n ?? 0;
}

/**
 * Problems not resolved or dismissed, newest first, with what the seller needs to recognise them.
 * A stopped update (push_dead) is shown under Stopped updates instead, so it is left out here, before
 * the limit, where many of them would otherwise crowd real problems out.
 */
export async function listOpenProblems(workspaceId: string, limit = 50): Promise<OpenProblem[]> {
  return db()<OpenProblem[]>`
    select i.id, i.kind, i.severity, i.status, i.details, i.created_at,
           i.channel_account_id, a.channel, a.display_name as account_name,
           -- A removed product keeps its name on the card but has no page to open.
           case when p.deleted_at is null then p.id end as product_id, p.title as product_title,
           l.title_snapshot as listing_title,
           e.metadata->>'external_order_id' as order_id
    from public.incidents i
    left join public.channel_accounts a on a.id = i.channel_account_id
    left join public.channel_listings l on l.id = i.channel_listing_id
    left join public.skus s on s.id = coalesce(i.sku_id, l.sku_id)
    left join public.products p on p.id = s.product_id
    left join public.ledger_events e
      on i.kind = 'oversell' and e.workspace_id = i.workspace_id and e.seq = (i.details->>'event_seq')::bigint
    where i.workspace_id = ${workspaceId} and i.status <> 'resolved' and i.kind <> 'push_dead'
      and (i.channel_account_id is null or a.deleted_at is null or i.kind in ('oversell', 'unmatched_sale'))
    order by i.severity, i.created_at desc
    limit ${limit}`;
}
