import type { ReadinessItem } from "@/connectors/contract";
import type {
  ImportCheckResponse,
  MarketplaceAccount,
  MarketplacesResponse,
  ShopSettingsResponse,
} from "@/contract/app-v1";
import { db } from "@/db/client";
import { channelName } from "@/domain/channels/names";
import type { Channel } from "@/domain/channels/types";
import { type HealthState, nextHealthCheckAt } from "@/jobs/health";
import { ACCOUNT_STATUS, describeImport, healthLine, type ImportStatus } from "@/lib/channel-status";
import { CONNECT, canConnect, shopAddressAsk } from "@/lib/launch";
import { loadReview, waitingCount } from "@/lib/operations/review";
import { instantUpdatesText, shopSettingsForm } from "@/lib/shop-settings";
import { ukDateTime } from "@/lib/time";

/**
 * The marketplaces the web offers to connect, in its order and on its terms: each one this workspace
 * can connect, and TikTok Shop as "Coming soon" until it can. Wix, Shopify and WooCommerce show only
 * where canConnect allows them (founder and test workspaces for now).
 */
function connectList(exempt: boolean): MarketplacesResponse["connect"] {
  return CONNECT.filter((c) => canConnect(c.channel, exempt) || c.channel === "tiktok").map((c) => ({
    channel: c.channel,
    channelName: channelName(c.channel),
    available: canConnect(c.channel, exempt),
    shopAddress: shopAddressAsk(c.channel),
  }));
}

/** The address a store-address shop was connected with, to fill in when it is reconnected. */
function shopOf(channel: Channel, externalId: string): string {
  // Shopify keeps the myshopify.com domain; WooCommerce the address without https:// (src/connectors).
  return channel === "woocommerce" ? `https://${externalId}` : externalId;
}

/** Marketplaces: the web's /app/channels, account by account, worded as there. */
export async function marketplacesFor(
  workspaceId: string,
  isOwner: boolean,
  exempt: boolean,
): Promise<MarketplacesResponse> {
  const [rows, toCheck] = await Promise.all([
    db()<
      {
        id: string;
        channel: Channel;
        display_name: string;
        external_account_id: string;
        status: string;
        sync_enabled: boolean;
        account_settings: Record<string, unknown>;
        last_inbound_at: Date | null;
        last_outbound_at: Date | null;
      }[]
    >`
      select id, channel, display_name, external_account_id, status, sync_enabled, account_settings, last_inbound_at, last_outbound_at
      from public.channel_accounts
      where workspace_id = ${workspaceId} and deleted_at is null
      order by created_at`,
    waitingCount(workspaceId),
  ]);
  const accounts: MarketplaceAccount[] = rows.map((a) => {
    const health = a.account_settings.health as HealthState | undefined;
    const readiness = (a.account_settings.readiness as { items?: ReadinessItem[] } | undefined)?.items ?? [];
    const imp = a.account_settings.import as ImportStatus | undefined;
    const ask = shopAddressAsk(a.channel);
    return {
      id: a.id,
      channel: a.channel,
      channelName: channelName(a.channel),
      name: a.display_name,
      status: ACCOUNT_STATUS[a.status] ?? { label: a.status, tone: "neutral" },
      reconnect: a.status === "auth_revoked",
      shopAddress: ask ? { ...ask, value: shopOf(a.channel, a.external_account_id) } : null,
      syncOn: a.sync_enabled,
      problems: health && !health.ok ? health.failed.map((f) => `Can't ${f.label}: ${f.message}`) : [],
      readiness: readiness
        .filter((r) => !r.ok)
        .map((r) => ({ label: r.label, message: r.message ?? null, action: r.action ?? null })),
      health: health ? healthLine(health, nextHealthCheckAt()) : null,
      importText: describeImport(imp),
      importedBefore: Boolean(imp?.state),
      ordersChecked: ukDateTime(a.last_inbound_at),
      lastSent: ukDateTime(a.last_outbound_at),
    };
  });
  return {
    isOwner,
    accounts,
    importedToCheck: toCheck,
    connect: isOwner ? connectList(exempt) : [],
  };
}

export async function shopSettingsFor(workspaceId: string, accountId: string): Promise<ShopSettingsResponse | null> {
  const [a] = await db()<
    { id: string; channel: Channel; display_name: string; account_settings: Record<string, unknown> }[]
  >`
    select id, channel, display_name, account_settings from public.channel_accounts
    where id = ${accountId} and workspace_id = ${workspaceId} and deleted_at is null`;
  if (!a) return null;
  const label = channelName(a.channel);
  const d = (a.account_settings.defaults ?? {}) as Record<string, string>;
  return {
    id: a.id,
    channelName: label,
    name: a.display_name,
    sections: shopSettingsForm(a.channel, label, d).map((s) => ({
      ...s,
      fields: s.fields.map((f) => ({
        ...f,
        ...(f.options ? { options: f.options.map((o) => [o[0], o[1]] as const) } : {}),
      })),
    })),
    instantUpdates: instantUpdatesText(a.channel, a.account_settings),
  };
}

export async function importCheckFor(workspaceId: string): Promise<ImportCheckResponse> {
  const [review, off] = await Promise.all([
    loadReview(workspaceId),
    db()<{ channel: string; sync_enabled: boolean }[]>`
      select channel, sync_enabled from public.channel_accounts
      where workspace_id = ${workspaceId} and deleted_at is null`,
  ]);
  return {
    waiting: review.waiting,
    marketplaces: review.marketplaces,
    groups: review.groups.map((g) => ({
      reason: g.reason,
      strong: g.strong,
      suggestedStock: g.suggestedStock,
      products: g.products.map((p) => ({
        productId: p.productId,
        title: p.title,
        photo: p.photo,
        sku: p.sku,
        barcode: p.barcode,
        onHand: p.onHand,
        listings: p.listings.map((l) => ({
          marketplace: l.marketplace,
          shop: l.shop,
          price: l.priceMinor === null ? "" : `£${(l.priceMinor / 100).toFixed(2)}`,
          quantity: l.quantity,
        })),
      })),
    })),
    syncOff: off.filter((a) => !a.sync_enabled).map((a) => channelName(a.channel)),
    connected: off.length,
  };
}
