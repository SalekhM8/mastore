import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { ReviewPrompt } from "@/components/app/ReviewPrompt";
import { TrackEvent } from "@/components/tracking/Pixels";
import {
  Badge,
  Button,
  ButtonLink,
  ChannelChip,
  channelName,
  Empty,
  Notice,
  PageHeader,
  SectionTitle,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { IconArrowRight, IconLink } from "@/components/ui/icons";
import type { ReadinessItem } from "@/connectors/contract";
import { type HealthState, nextHealthCheckAt } from "@/jobs/health";

import { canConnect } from "@/lib/launch";
import { supabaseServer } from "@/lib/supabase/server";
import { ukDateTime, ukTime } from "@/lib/time";
import { requireWorkspace } from "@/lib/workspace";
import { checkOrdersNow, importListingsAction, setSyncEnabled } from "./actions";

const CONNECT = [
  { channel: "ebay", href: "/connect/ebay/start" },
  { channel: "amazon", href: "/connect/amazon/start" },
  { channel: "etsy", href: "/connect/etsy/start" },
  { channel: "tiktok", href: "/connect/tiktok/start" },
  { channel: "depop", href: "/connect/depop/start" },
  { channel: "onbuy", href: "/connect/onbuy" },
] as const;

const STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  connecting: { label: "Connecting", tone: "neutral" },
  healthy: { label: "Connected", tone: "ok" },
  degraded: { label: "Needs attention", tone: "warn" },
  auth_revoked: { label: "Reconnect needed", tone: "bad" },
  disconnected: { label: "Disconnected", tone: "bad" },
};

interface ImportStatus {
  state?: string;
  seen?: number;
  created?: number;
  linked?: number;
  skipped?: number;
  error?: string;
  finished_at?: string;
}

const when = (iso: string | null | undefined) => ukDateTime(iso);

/** Where Reconnect starts for a marketplace: the same place as connecting it. */
function reconnectHref(channel: string): string {
  return CONNECT.find((c) => c.channel === channel)?.href ?? `/connect/${channel}/start`;
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function describeImport(s: ImportStatus | undefined): string {
  if (!s?.state) return "Not imported yet";
  if (s.state === "running") return `Importing… ${s.seen ?? 0} so far`;
  if (s.state === "failed") return `Import failed: ${s.error ?? "unknown error"}`;
  const parts = [
    `${s.created ?? 0} new product${s.created === 1 ? "" : "s"}`,
    ...(s.linked ? [`${s.linked} already in Mastore`] : []),
    ...(s.skipped ? [`${s.skipped} left out (drafts or removed in Mastore)`] : []),
  ];
  return `Imported ${plural(s.seen ?? 0, "listing")}${s.finished_at ? ` on ${when(s.finished_at)}` : ""}: ${parts.join(", ")}`;
}

export default async function ChannelsPage(props: PageProps<"/app/channels">) {
  const { workspace, billing, role } = await requireWorkspace();
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const welcome = sp.welcome === "1";
  const supabase = await supabaseServer();
  const { data: accounts } = await supabase
    .from("channel_accounts")
    .select(
      "id, channel, display_name, marketplace, status, sync_enabled, account_settings, last_inbound_at, last_outbound_at, created_at",
    )
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .order("created_at");

  return (
    <div>
      <PageHeader
        eyebrow="Marketplaces"
        title="Marketplaces"
        description="Listings you publish from Mastore stay in sync from the start. Listings that were already on a marketplace start syncing after a quick check. Switch a shop's sync off to pause it."
      />
      <ClearMessageParams />
      {welcome ? <TrackEvent name="signup" /> : null}
      {/* Activation for ad optimisation: the moment a second marketplace is connected. */}
      {notice && (accounts ?? []).filter((a) => a.status === "healthy").length === 2 ? (
        <TrackEvent name="activated" />
      ) : null}
      {welcome ? (
        <Notice kind="info">
          Welcome to Mastore. Your 14-day trial has started, no card needed. Connect the marketplace you sell on most
          first, then a second one: that is when stock starts staying in sync.
        </Notice>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ReviewPrompt workspaceId={workspace.id} />

      {(accounts?.length ?? 0) === 0 ? (
        <Empty title="No marketplaces connected" icon={<IconLink size={40} />}>
          Start with the marketplace you sell on most. Mastore imports your listings and asks you to check any that look
          like the same item before it keeps them in sync.
        </Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Marketplace</Th>
              <Th>Status</Th>
              <Th>Listings</Th>
              <Th>Sync</Th>
              <Th>Activity</Th>
            </tr>
          </thead>
          <tbody>
            {accounts?.map((a) => {
              const imp = ((a.account_settings ?? {}) as { import?: ImportStatus }).import;
              const st = STATUS[a.status] ?? { label: a.status, tone: "neutral" as const };
              const health = ((a.account_settings ?? {}) as { health?: HealthState }).health;
              const missing = (
                ((a.account_settings ?? {}) as { readiness?: { items: ReadinessItem[] } }).readiness?.items ?? []
              ).filter((i) => !i.ok);
              return (
                <tr key={a.id}>
                  <Td>
                    <ChannelChip channel={a.channel} label />
                    <div className="mt-2 font-medium">{a.display_name}</div>
                    <a
                      href={`/app/channels/${a.id}/settings`}
                      className="mt-0.5 block t-small font-semibold text-orange-600 underline-offset-4 hover:underline"
                    >
                      Shop settings
                    </a>
                    {role === "owner" ? (
                      <a
                        href={`/app/channels/${a.id}/disconnect`}
                        className="mt-0.5 block t-small text-ink-2 underline-offset-4 hover:underline"
                      >
                        Disconnect
                      </a>
                    ) : null}
                  </Td>
                  <Td>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {a.status === "auth_revoked" ? (
                      role === "owner" ? (
                        <div className="mt-2">
                          <ButtonLink href={reconnectHref(a.channel)} size="sm" prefetch={false}>
                            Reconnect
                          </ButtonLink>
                        </div>
                      ) : (
                        <div className="mt-2 max-w-64 t-small text-ink-2">Ask the owner to reconnect it.</div>
                      )
                    ) : null}
                    {health && !health.ok ? (
                      <ul className="mt-2 max-w-64 t-small text-warn-ink">
                        {health.failed.map((f) => (
                          <li key={f.check}>
                            Can't {f.label}: {f.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {missing.length > 0 ? (
                      <div className="mt-2 max-w-72 rounded-[var(--radius-field)] bg-warn-tint px-3 py-2">
                        <div className="t-small font-semibold text-ink">
                          Before your first listing, {channelName(a.channel)} needs:
                        </div>
                        <ul className="mt-1 flex flex-col gap-1.5">
                          {missing.map((m) => (
                            <li key={m.key} className="t-small text-ink-2">
                              <span className="font-medium text-ink">{m.label}.</span> {m.message}
                              {m.action ? (
                                <a
                                  href={m.action.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-1 font-semibold text-orange-600 underline-offset-4 hover:underline"
                                >
                                  {m.action.label} ↗
                                </a>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                        <div className="mt-1.5 t-small text-ink-3">Done it? Press Check this shop now.</div>
                      </div>
                    ) : null}
                    {health ? (
                      <div className="mt-1 max-w-64 t-small tnum text-ink-3">
                        {health.ok
                          ? `All checks passed · ${when(health.checked_at)}`
                          : `Last checked ${when(health.checked_at)}. Checked every 3 hours; next check about ${ukTime(nextHealthCheckAt())}, or press Check this shop now.`}
                      </div>
                    ) : null}
                  </Td>
                  <Td>
                    <div className="text-ink-2">{describeImport(imp)}</div>
                    <form action={importListingsAction} className="mt-2">
                      <input type="hidden" name="accountId" value={a.id} />
                      <Button type="submit" tone="tertiary" size="sm">
                        {imp?.state ? "Import again" : "Import listings"}
                      </Button>
                    </form>
                  </Td>
                  <Td>
                    <form action={setSyncEnabled} className="flex items-center gap-2">
                      <input type="hidden" name="accountId" value={a.id} />
                      <input type="hidden" name="enabled" value={a.sync_enabled ? "0" : "1"} />
                      <button
                        type="submit"
                        aria-pressed={a.sync_enabled}
                        disabled={role !== "owner"}
                        className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 ${a.sync_enabled ? "bg-orange-600" : "bg-line-strong"}`}
                        title={`${a.sync_enabled ? "Sync on" : "Sync off"}${role === "owner" ? "" : ". Only the owner can change this."}`}
                      >
                        <span
                          className={`inline-block h-6 w-6 rounded-full bg-white shadow-[0_1px_3px_rgba(26,26,26,.25)] transition-transform duration-200 ${a.sync_enabled ? "translate-x-[22px]" : "translate-x-0.5"}`}
                        />
                      </button>
                      <span className="t-small whitespace-nowrap text-ink-2">
                        {a.sync_enabled ? "Sync on" : "Sync off"}
                      </span>
                    </form>
                    {role === "owner" ? null : (
                      <div className="mt-1 t-small text-ink-3">Only the owner can change this.</div>
                    )}
                  </Td>
                  <Td className="text-ink-2">
                    <div className="t-small tnum whitespace-nowrap">Orders last checked: {when(a.last_inbound_at)}</div>
                    <div className="t-small tnum whitespace-nowrap">Last update sent: {when(a.last_outbound_at)}</div>
                    <form action={checkOrdersNow} className="mt-2">
                      <input type="hidden" name="accountId" value={a.id} />
                      <Button type="submit" tone="tertiary" size="sm">
                        Check this shop now
                      </Button>
                    </form>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <div className="mt-10">
        <SectionTitle>Add a marketplace</SectionTitle>
        {role === "owner" ? null : (
          <p className="-mt-2 mb-3 t-small text-ink-2">Only the workspace owner can connect a marketplace.</p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(role === "owner" ? CONNECT : []).map((c) =>
          canConnect(c.channel, billing.exempt) ? (
            <a key={c.channel} href={c.href} className="card lift flex items-center justify-between gap-3 p-4">
              <ChannelChip channel={c.channel} label />
              <span className="inline-flex items-center gap-1 t-small font-semibold text-orange-600">
                Connect <IconArrowRight size={16} />
              </span>
            </a>
          ) : c.channel === "tiktok" ? (
            <div key={c.channel} className="card flex items-center justify-between gap-3 p-4">
              <ChannelChip channel={c.channel} label />
              <span className="t-small text-ink-2">Coming soon</span>
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}
