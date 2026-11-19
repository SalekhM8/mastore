import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AccountContext } from "@/connectors/contract";
import type { Channel, CredentialBundle, WorkspaceId } from "@/domain/channels/types";
import { decryptCredentials, encryptCredentials, masterKeyFromBase64 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { db, json } from "./client";
import { logActivity } from "./ops";

export interface ChannelAccountRow {
  id: string;
  workspace_id: string;
  channel: Channel;
  external_account_id: string;
  display_name: string;
  marketplace: string;
  credentials_ciphertext: Buffer | null;
  credentials_key_id: string | null;
  token_expires_at: Date | null;
  scopes: string[];
  status: "connecting" | "healthy" | "degraded" | "auth_revoked" | "disconnected";
  sync_enabled: boolean;
  account_settings: Record<string, unknown>;
}

function masterKey() {
  const e = env();
  return masterKeyFromBase64(e.CREDENTIALS_MASTER_KEY_ID, e.CREDENTIALS_MASTER_KEY);
}

export async function getChannelAccount(id: string): Promise<ChannelAccountRow | null> {
  const rows = await db()<
    ChannelAccountRow[]
  >`select * from public.channel_accounts where id = ${id} and deleted_at is null`;
  return rows[0] ?? null;
}

/**
 * Loads an account and decrypts its credentials for one job. The bundle lives in memory for the
 * duration of the call and is never returned to a browser.
 */
export async function loadAccountContext(
  id: string,
): Promise<{ row: ChannelAccountRow; context: AccountContext } | null> {
  const row = await getChannelAccount(id);
  if (!row?.credentials_ciphertext) return null;
  const key = masterKey();
  if (row.credentials_key_id !== key.id) {
    throw new Error(
      `account ${id} is wrapped with key ${row.credentials_key_id}, active key is ${key.id}; run the rewrap job`,
    );
  }
  const credentials = decryptCredentials(
    Buffer.from(row.credentials_ciphertext),
    { workspaceId: row.workspace_id, channelAccountId: row.id },
    key,
  );
  return {
    row,
    context: {
      workspaceId: row.workspace_id as WorkspaceId,
      channelAccountId: row.id,
      externalAccountId: row.external_account_id,
      marketplace: row.marketplace,
      credentials,
      settings: row.account_settings,
    },
  };
}

export async function saveCredentials(input: {
  workspaceId: string;
  channelAccountId: string;
  bundle: CredentialBundle;
}): Promise<void> {
  const { ciphertext, keyId } = encryptCredentials(
    input.bundle,
    { workspaceId: input.workspaceId, channelAccountId: input.channelAccountId },
    masterKey(),
  );
  await db()`
    update public.channel_accounts
    set credentials_ciphertext = ${ciphertext}, credentials_key_id = ${keyId},
        token_expires_at = ${input.bundle.expiresAt ?? null}, scopes = ${input.bundle.scopes as string[]}
    where id = ${input.channelAccountId} and workspace_id = ${input.workspaceId}`;
}

/**
 * Create or reconnect an account after OAuth. Returns the account id.
 *
 * Reconnecting keeps the seller's sync switch as it was: a shop they paused stays paused. A shop that
 * was disconnected from Mastore (removed) starts syncing again, as on a first connect. When the shop
 * had lost its sign-in, the updates that failed meanwhile are sent again and its sign-in problem closes.
 */
export async function upsertConnectedAccount(input: {
  workspaceId: string;
  channel: Channel;
  externalAccountId: string;
  displayName: string;
  marketplace: string;
  bundle: CredentialBundle;
  settings?: Record<string, unknown>;
}): Promise<string> {
  const sql = db();
  const rows = await sql<{ id: string; prev_status: string | null; prev_removed: boolean | null }[]>`
    with prev as (
      select status, deleted_at is not null as removed from public.channel_accounts
      where workspace_id = ${input.workspaceId} and channel = ${input.channel} and external_account_id = ${input.externalAccountId}
    )
    insert into public.channel_accounts (workspace_id, channel, external_account_id, display_name, marketplace, status, sync_enabled, account_settings)
    values (${input.workspaceId}, ${input.channel}, ${input.externalAccountId}, ${input.displayName}, ${input.marketplace}, 'healthy', true, ${json(sql, input.settings ?? {})})
    on conflict (workspace_id, channel, external_account_id)
    do update set display_name = excluded.display_name, status = 'healthy', deleted_at = null,
                  -- The last health check's failures were about the old sign-in: the next check reruns them.
                  account_settings = public.channel_accounts.account_settings - 'health' - 'last_status_detail',
                  sync_enabled = case when public.channel_accounts.deleted_at is not null then true
                                      else public.channel_accounts.sync_enabled end
    returning id, (select status from prev) as prev_status, (select removed from prev) as prev_removed`;
  const row = rows[0];
  if (!row) throw new Error("upsertConnectedAccount returned no row");
  await saveCredentials({ workspaceId: input.workspaceId, channelAccountId: row.id, bundle: input.bundle });
  if (row.prev_status && !row.prev_removed) {
    const r = await afterReconnect(input.workspaceId, row.id);
    if (r.requeued > 0)
      await logActivity({
        workspaceId: input.workspaceId,
        channelAccountId: row.id,
        message: `${input.displayName} signed in again. Sending the ${r.requeued === 1 ? "update" : `${r.requeued} updates`} that could not reach it while it was disconnected.`,
      });
  }
  return row.id;
}

/** Updates older than this are not sent again on reconnect: the seller has likely moved on. */
const RETRY_ON_RECONNECT_DAYS = 14;

/**
 * A shop signed in again: send the updates that could not reach it, and close its sign-in problem.
 * Only the newest stopped update per listing and kind is sent, and only when nothing newer has
 * succeeded or is waiting; a stale stock update is dropped by the push job's own ordering check.
 * Updates the marketplace rejected outright (terminal) would fail the same way, so they stay put.
 */
export async function afterReconnect(
  workspaceId: string,
  accountId: string,
): Promise<{ requeued: number; resolved: number }> {
  const sql = db();
  const failed = await sql`
    update public.push_jobs set next_attempt_at = now()
    where workspace_id = ${workspaceId} and channel_account_id = ${accountId} and status = 'failed'
    returning id`;
  const dead = await sql`
    update public.push_jobs j set status = 'queued', attempts = 0, next_attempt_at = now(), last_error = null, finished_at = null
    where j.id in (
      select distinct on (d.channel_listing_id, d.kind) d.id from public.push_jobs d
      where d.workspace_id = ${workspaceId} and d.channel_account_id = ${accountId} and d.status = 'dead'
        and coalesce(d.last_error->>'kind', '') <> 'terminal'
        and d.created_at > now() - make_interval(days => ${RETRY_ON_RECONNECT_DAYS})
      order by d.channel_listing_id, d.kind, d.created_at desc)
      and not exists (
        select 1 from public.push_jobs n
        where n.channel_listing_id = j.channel_listing_id and n.kind = j.kind and n.id <> j.id
          and (n.status in ('queued','running','failed') or (n.status = 'succeeded' and n.created_at > j.created_at)))
    returning j.id`;
  const resolved = await sql`
    update public.incidents set status = 'resolved', resolved_at = now()
    where workspace_id = ${workspaceId} and channel_account_id = ${accountId} and kind = 'auth_revoked' and status <> 'resolved'
    returning id`;
  return { requeued: failed.length + dead.length, resolved: resolved.length };
}

export async function setAccountStatus(
  id: string,
  status: ChannelAccountRow["status"],
  detail?: string,
): Promise<void> {
  const sql = db();
  await sql`
    update public.channel_accounts
    set status = ${status}, last_health_check_at = now(),
        account_settings = account_settings || ${json(sql, { last_status_detail: detail ?? null })}
    where id = ${id}`;
}

export async function touchAccount(id: string, direction: "inbound" | "outbound"): Promise<void> {
  if (direction === "inbound") await db()`update public.channel_accounts set last_inbound_at = now() where id = ${id}`;
  else await db()`update public.channel_accounts set last_outbound_at = now() where id = ${id}`;
}

export async function findAccountByExternalId(
  channel: Channel,
  externalAccountId: string,
): Promise<ChannelAccountRow[]> {
  return db()<ChannelAccountRow[]>`
    select * from public.channel_accounts
    where channel = ${channel} and external_account_id = ${externalAccountId} and deleted_at is null`;
}

export async function listAccountsForPull(channel: Channel): Promise<ChannelAccountRow[]> {
  return db()<ChannelAccountRow[]>`
    select * from public.channel_accounts
    where channel = ${channel} and deleted_at is null and sync_enabled and status in ('healthy','degraded')
      and not exists (select 1 from public.workspaces sw where sw.id = channel_accounts.workspace_id and sw.settings ? 'sync_stopped_at')
    order by last_health_check_at nulls first`;
}

/** Merge keys into an account's settings. */
export async function mergeAccountSettings(id: string, settings: Record<string, unknown>): Promise<void> {
  const sql = db();
  await sql`update public.channel_accounts set account_settings = account_settings || ${json(sql, settings)} where id = ${id}`;
}

/** Problems about an order, which outlive the shop's connection. */
export const ORDER_PROBLEMS = ["oversell", "unmatched_sale"] as const;

/**
 * Disconnect: Mastore stops speaking to this account. Sync off, stored credentials erased, queued
 * and stopped pushes cancelled, its connection problems closed, the account hidden. Listings stay live on the marketplace and keep their link to
 * products, so connecting the same account again resumes where it stopped.
 */
export async function disconnectAccount(workspaceId: string, id: string): Promise<boolean> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    update public.channel_accounts
    set status = 'disconnected', sync_enabled = false, deleted_at = now(),
        credentials_ciphertext = null, credentials_key_id = null
    where id = ${id} and workspace_id = ${workspaceId} and deleted_at is null
    returning id`;
  if (!rows[0]) return false;
  await sql`
    update public.push_jobs set status = 'superseded'
    where channel_account_id = ${id} and status in ('queued', 'failed', 'dead')`;
  // A publish it cancelled never reached the marketplace: once reconnected, the product offers Try again.
  await sql`
    update public.channel_listings
    set status = 'error',
        last_error = ${json(sql, { messageForSeller: "Publishing stopped because this marketplace was disconnected. Reconnect it, then try again." })}
    where channel_account_id = ${id} and status = 'pending' and external_listing_id like 'pending:%'`;
  // Problems about the connection itself (sign-in lost, stopped updates, differing counts) can't be
  // acted on any more. An oversell or unmatched sale is about an order the seller may still have to
  // refund or adjust by hand, so it stays until dismissed.
  await sql`
    update public.incidents set status = 'resolved', resolved_at = now(),
        details = details || jsonb_build_object('closed_by', 'disconnect')
    where workspace_id = ${workspaceId} and channel_account_id = ${id} and status <> 'resolved'
      and kind not in ${sql(ORDER_PROBLEMS)}`;
  return true;
}

/** How long a connection started on the marketplace's side waits for the seller to sign in. */
export const PENDING_CONNECTION_MINUTES = 60;
const PENDING_AAD = (id: string) => ({ workspaceId: "pending", channelAccountId: id });

export interface PendingConnection {
  readonly id: string;
  readonly channel: Channel;
  readonly externalAccountId: string;
  readonly displayName: string;
  readonly marketplace: string | null;
  readonly expiresAt: Date;
}

/**
 * Who a pending connection is for. A store install waits for a signed-in seller to confirm it on the
 * web (/connect/confirm). One from the phone app waits only for that app's finish, which proves it
 * holds the verifier (src/lib/app-connect.ts). Their tokens are hashed under different labels, so
 * neither path can find, show or claim the other's: an app token reaching the web confirm page (say,
 * intercepted on its way back to the app) matches nothing there.
 */
export type PendingPurpose = "store_install" | "app" | "woocommerce_keys";

/**
 * "woocommerce_keys": the key pair a WooCommerce site POSTs to Mastore, waiting for the seller's
 * browser to come back from the site's approval page (seconds later). Its token is derived from the
 * connect state's nonce, which only that browser's cookie and Mastore's secret can reproduce.
 */
const PENDING_LABEL: Record<PendingPurpose, string> = {
  store_install: "",
  app: "app-connect-pending:",
  woocommerce_keys: "woocommerce-keys-pending:",
};

function pendingHash(token: string, purpose: PendingPurpose): string {
  return createHash("sha256").update(`${PENDING_LABEL[purpose]}${token}`).digest("hex");
}

/** A store install waits an hour for the seller to sign in; the app's finish follows within minutes. */
const PENDING_MINUTES: Record<PendingPurpose, number> = {
  store_install: PENDING_CONNECTION_MINUTES,
  app: 10,
  woocommerce_keys: 15,
};

/**
 * Holds a connection until it is confirmed (see PendingPurpose). Returns the raw token; only its
 * hash is stored.
 */
export async function savePendingConnection(input: {
  channel: Channel;
  externalAccountId: string;
  displayName: string;
  marketplace: string | null;
  bundle: CredentialBundle;
  purpose?: PendingPurpose;
  /** A token the caller derived (woocommerce_keys). Otherwise a random one. */
  token?: string;
}): Promise<string> {
  const purpose = input.purpose ?? "store_install";
  const token = input.token ?? randomBytes(32).toString("base64url");
  const id = randomUUID();
  const { ciphertext, keyId } = encryptCredentials(input.bundle, PENDING_AAD(id), masterKey());
  await db()`
    insert into public.pending_connections
      (id, token_hash, channel, external_account_id, display_name, marketplace, credentials_ciphertext, credentials_key_id, expires_at)
    values (${id}, ${pendingHash(token, purpose)}, ${input.channel}, ${input.externalAccountId},
            ${input.displayName}, ${input.marketplace}, ${ciphertext}, ${keyId},
            now() + make_interval(mins => ${PENDING_MINUTES[purpose]}))
    on conflict (token_hash) do nothing`;
  return token;
}

/**
 * Takes the credentials a pending connection holds, once, for the caller to check and connect itself
 * (WooCommerce: the key pair is checked against the store before the account exists). Nothing secret
 * stays in the row. Null when the token is unknown, used or expired.
 */
export async function takePendingCredentials(token: string, purpose: PendingPurpose): Promise<CredentialBundle | null> {
  const rows = await db()<{ id: string; credentials_ciphertext: Buffer }[]>`
    update public.pending_connections
    set claimed_at = now()
    where token_hash = ${pendingHash(token, purpose)} and claimed_at is null and expires_at > now()
    returning id, credentials_ciphertext`;
  const r = rows[0];
  if (!r) return null;
  const bundle = decryptCredentials(r.credentials_ciphertext, PENDING_AAD(r.id), masterKey()) as CredentialBundle;
  await db()`update public.pending_connections set credentials_ciphertext = '\\x00' where id = ${r.id}`;
  return bundle;
}

/** What is waiting for this token, without decrypting anything. Null when unknown, used or expired. */
export async function findPendingConnection(
  token: string,
  purpose: PendingPurpose = "store_install",
): Promise<PendingConnection | null> {
  const rows = await db()<
    {
      id: string;
      channel: Channel;
      external_account_id: string;
      display_name: string;
      marketplace: string | null;
      expires_at: Date;
    }[]
  >`
    select id, channel, external_account_id, display_name, marketplace, expires_at from public.pending_connections
    where token_hash = ${pendingHash(token, purpose)} and claimed_at is null and expires_at > now()`;
  const r = rows[0];
  return r
    ? {
        id: r.id,
        channel: r.channel,
        externalAccountId: r.external_account_id,
        displayName: r.display_name,
        marketplace: r.marketplace,
        expiresAt: r.expires_at,
      }
    : null;
}

/**
 * Claims a pending connection for a workspace, once: connects the account with its credentials and
 * returns the account id. Null when the token is unknown, already used or expired.
 */
export async function claimPendingConnection(
  token: string,
  workspaceId: string,
  purpose: PendingPurpose = "store_install",
): Promise<{ accountId: string; pending: PendingConnection } | null> {
  const rows = await db()<
    {
      id: string;
      channel: Channel;
      external_account_id: string;
      display_name: string;
      marketplace: string | null;
      expires_at: Date;
      credentials_ciphertext: Buffer;
      credentials_key_id: string;
    }[]
  >`
    update public.pending_connections
    set claimed_at = now(), claimed_workspace_id = ${workspaceId}
    where token_hash = ${pendingHash(token, purpose)} and claimed_at is null and expires_at > now()
    returning id, channel, external_account_id, display_name, marketplace, expires_at, credentials_ciphertext, credentials_key_id`;
  const r = rows[0];
  if (!r) return null;
  const bundle = decryptCredentials(r.credentials_ciphertext, PENDING_AAD(r.id), masterKey()) as CredentialBundle;
  const accountId = await upsertConnectedAccount({
    workspaceId,
    channel: r.channel,
    externalAccountId: r.external_account_id,
    displayName: r.display_name,
    marketplace: r.marketplace ?? "",
    bundle,
  });
  // The credentials now live on the account; nothing secret stays in the pending row.
  await db()`update public.pending_connections set credentials_ciphertext = '\\x00' where id = ${r.id}`;
  return {
    accountId,
    pending: {
      id: r.id,
      channel: r.channel,
      externalAccountId: r.external_account_id,
      displayName: r.display_name,
      marketplace: r.marketplace,
      expiresAt: r.expires_at,
    },
  };
}

/**
 * Workspaces that have ever connected one of these marketplace accounts (by id or username),
 * disconnected ones included: a marketplace's account-deletion notice concerns them while Mastore
 * may still hold their data.
 */
export async function workspacesEverConnected(channel: Channel, externalIds: readonly string[]): Promise<string[]> {
  if (externalIds.length === 0) return [];
  const rows = await db()<{ workspace_id: string }[]>`
    select distinct workspace_id from public.channel_accounts
    where channel = ${channel} and external_account_id = any(${externalIds as string[]}::text[])`;
  return rows.map((r) => r.workspace_id);
}

/** Each connected marketplace's status and last health check, for the "having trouble" banners. */
export async function accountHealth(
  workspaceId: string,
): Promise<{ id: string; channel: Channel; status: string; health: unknown }[]> {
  return db()<{ id: string; channel: Channel; status: string; health: unknown }[]>`
    select id, channel, status, account_settings->'health' as health from public.channel_accounts
    where workspace_id = ${workspaceId} and deleted_at is null
    order by created_at`;
}
