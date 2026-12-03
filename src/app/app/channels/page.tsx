import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { ReviewPrompt } from "@/components/app/ReviewPrompt";
import { SetupSteps } from "@/components/app/SetupSteps";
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
import { db } from "@/db/client";
import { setupSteps } from "@/domain/setup-steps";
import { type HealthState, nextHealthCheckAt } from "@/jobs/health";

import { describeImport, healthLine, type ImportStatus, ACCOUNT_STATUS as STATUS } from "@/lib/channel-status";
import { CONNECT, canConnect, connectable } from "@/lib/launch";
import { waitingCount } from "@/lib/operations/review";
import { supabaseServer } from "@/lib/supabase/server";
import { ukDateTime } from "@/lib/time";
import { ownerToAsk, requireWorkspace } from "@/lib/workspace";
import { checkOrdersNow, importListingsAction, setSyncEnabled } from "./actions";

/** Long enough for work started after the response (an import, sends to marketplaces) to finish. */
export const maxDuration = 300;

const when = (iso: string | null | undefined) => ukDateTime(iso);

/** Where Reconnect starts for a marketplace: the same place as connecting it. */
function reconnectHref(channel: string): string {
  return CONNECT.find((c) => c.channel === channel)?.href ?? `/connect/${channel}/start`;
}

export default async function ChannelsPage(props: PageProps<"/app/channels">) {
  const { userId, workspace, billing, role } = await requireWorkspace();
  const ask = role === "owner" ? "" : await ownerToAsk(workspace.id);
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const welcome = sp.welcome === "1";
  // Back from Stripe with a card: the card-first trial has just started.
  const started = sp.started === "1";
  const supabase = await supabaseServer();
  const { data: accounts } = await supabase
    .from("channel_accounts")
    .select(
      "id, channel, display_name, marketplace, status, sync_enabled, account_settings, last_inbound_at, last_outbound_at, created_at",
    )
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .order("created_at");
  const healthy = (accounts ?? []).filter((a) => a.status === "healthy");
  // Counted only when the newest one was connected moments ago, so a later notice on this page
  // (an import starting, a setting saved) never reports the same connection twice.
  const newest = healthy.at(-1);
  const justConnected = newest && Date.now() - new Date(newest.created_at).getTime() < 30 * 60_000 ? healthy.length : 0;

  // "Let's get you fully synced": the owner's steps, from what is really connected, waiting and switched
  // on. What they ticked at sign-up and when they finished the welcome are on their own account.
  let setup: { steps: ReturnType<typeof setupSteps>; startedAt: string | null } | null = null;
  if (role === "owner") {
    const [meta, waiting] = await Promise.all([
      db()<{ sells_on: unknown; started: string | null }[]>`
        select raw_user_meta_data->'sells_on' as sells_on, raw_user_meta_data->>'setup_started_at' as started
        from auth.users where id = ${userId}`,
      waitingCount(workspace.id),
    ]);
    const sells = meta[0]?.sells_on;
    const steps = setupSteps({
      sellsOn: Array.isArray(sells) ? sells.filter((s): s is string => typeof s === "string") : [],
      connectable: connectable(billing.exempt),
      accounts: (accounts ?? []).map((a) => {
        const state = ((a.account_settings ?? {}) as { import?: ImportStatus }).import?.state;
        return {
          channel: a.channel,
          status: a.status,
          syncEnabled: a.sync_enabled,
          importing: state === "queued" || state === "running",
        };
      }),
      waitingReview: waiting,
    });
    if (steps.some((s) => !s.done)) setup = { steps, startedAt: meta[0]?.started ?? null };
  }

  return (
    <div>
      <PageHeader
        eyebrow="Marketplaces"
        title="Marketplaces"
        description="Listings you publish from Mastore stay in sync from the start. Listings that were already on a marketplace start syncing after a quick check. Switch a shop's sync off to pause it."
      />
      <ClearMessageParams />
      {welcome ? <TrackEvent name="signup" /> : null}
      {/* For ad optimisation, once each: the first marketplace connected, then the second (activation). */}
      {notice && justConnected === 1 ? <TrackEvent name="connected" /> : null}
      {notice && justConnected === 2 ? <TrackEvent name="activated" /> : null}
      {started ? <TrackEvent name="plan_chosen" /> : null}
      {welcome || started ? (
        <Notice kind="info">
          {started
            ? "Welcome to Mastore. Your 7 free days have started and nothing is taken until day 8."
            : "Welcome to Mastore."}{" "}
          Connect the marketplace you sell on most first, then a second one: that is when stock starts staying in sync.
        </Notice>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {setup ? <SetupSteps shop={workspace.name} steps={setup.steps} startedAt={setup.startedAt} /> : null}
      <ReviewPrompt workspaceId={workspace.id} />

      {(accounts?.length ?? 0) === 0 ? (
        <Empty title="No marketplaces connected" icon={<IconLink size={40} />}>
          {role === "owner"
            ? "Start with the marketplace you sell on most. Mastore imports your listings and asks you to check any that look like the same item before it keeps them in sync."
            : `Only the workspace owner can connect a marketplace. Ask ${ask} to connect one; its listings and orders then show up here and across Mastore.`}
        </Empty>
      ) : (
        <div id="marketplace-list" className="scroll-mt-6">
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
                          <div className="mt-2 max-w-64 t-small text-ink-2">Ask {ask} to reconnect it.</div>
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
                          {healthLine(health, nextHealthCheckAt())}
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
                      <div className="t-small tnum whitespace-nowrap">
                        Orders last checked: {when(a.last_inbound_at)}
                      </div>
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
        </div>
      )}

      <div id="add-marketplace" className="mt-10 scroll-mt-6">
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
