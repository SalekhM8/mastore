import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { MarketplaceTrouble } from "@/components/app/MarketplaceTrouble";
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  channelName,
  Empty,
  Notice,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { listOpenProblems } from "@/db/ops";
import { stoppedUpdates } from "@/db/push-jobs";
import { describeProblem, reconnectHref } from "@/domain/ops/problems";
import { describeChange, describeError, jobBadge } from "@/domain/ops/updates";
import { supabaseServer } from "@/lib/supabase/server";
import { ukDateTime, ukTime } from "@/lib/time";
import { ownerToAsk, requireWorkspace } from "@/lib/workspace";
import { dismissProblem, retryJob } from "./actions";

export default async function UpdatesPage(props: PageProps<"/app/sync">) {
  const { workspace, role } = await requireWorkspace();
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const supabase = await supabaseServer();
  const ws = workspace.id;
  const [jobs, stopped, openProblems] = await Promise.all([
    supabase
      .from("push_jobs")
      .select(
        "id, kind, status, attempts, desired, next_attempt_at, last_error, created_at, channel_accounts(channel, display_name, sync_enabled, status, deleted_at), channel_listings(external_listing_id, title_snapshot)",
      )
      .eq("workspace_id", ws)
      .neq("status", "superseded")
      .order("created_at", { ascending: false })
      .limit(100),
    stoppedUpdates(ws),
    listOpenProblems(ws),
  ]);
  // A stopped update shows once, under Stopped updates with its Retry (listOpenProblems leaves it out).
  const problems = openProblems;
  const stoppedIds = new Set(stopped.map((j) => j.id));
  const ask = role === "owner" ? null : await ownerToAsk(ws);

  return (
    <div>
      <PageHeader
        eyebrow="Updates"
        title="Updates"
        description="Every change Mastore sends to your marketplaces, and anything that needs you."
        actions={
          <ButtonLink href="/app/sync/activity" tone="tertiary" size="sm">
            See all activity
          </ButtonLink>
        }
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <MarketplaceTrouble workspaceId={ws} />

      <h2 id="problems" className="t-h4 mb-3 text-ink">
        Problems
      </h2>
      {problems.length ? (
        <Card className="p-0">
          <ul className="divide-y divide-line">
            {problems.map((p) => {
              const view = describeProblem({
                kind: p.kind,
                details: p.details ?? {},
                marketplace: p.channel ? channelName(p.channel) : null,
                reconnectHref: p.channel ? reconnectHref(p.channel) : null,
                accountId: p.channel_account_id,
                owner: ask ?? undefined,
                productId: p.product_id,
                productTitle: p.product_title,
                listingTitle: p.listing_title,
                orderId: p.order_id,
                isOwner: role === "owner",
              });
              const lastSeen = typeof p.details?.last_seen_at === "string" ? p.details.last_seen_at : null;
              return (
                <li key={p.id} className="flex flex-col gap-2 px-5 py-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Badge tone={p.severity === 1 ? "bad" : "warn"}>{view.title}</Badge>
                    <span className="tnum t-small text-ink-3">
                      {ukDateTime(p.created_at)}
                      {view.repeats && lastSeen
                        ? ` · happened ${view.repeats} times, last at ${ukDateTime(lastSeen)}`
                        : ""}
                    </span>
                  </div>
                  <p className="max-w-3xl text-[15px] text-ink-2">{view.body}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {view.action ? (
                      <ButtonLink
                        href={view.action.href}
                        size="sm"
                        prefetch={view.action.href.startsWith("/connect/") ? false : null}
                      >
                        {view.action.label}
                      </ButtonLink>
                    ) : null}
                    {view.alternative ? (
                      <ButtonLink href={view.alternative.href} size="sm" tone="tertiary">
                        {view.alternative.label}
                      </ButtonLink>
                    ) : null}
                    {view.note ? <span className="t-small text-ink-2">{view.note}</span> : null}
                    {view.dismissible ? (
                      <form action={dismissProblem}>
                        <input type="hidden" name="incidentId" value={p.id} />
                        <Button type="submit" tone="tertiary" size="sm">
                          Dismiss
                        </Button>
                      </form>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : (
        <Empty>No problems. Mastore tells you here if something needs you.</Empty>
      )}

      <h2 id="attention" className="t-h4 mt-10 mb-3 text-ink">
        Stopped updates
      </h2>
      {stopped.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Stopped</Th>
              <Th>Marketplace</Th>
              <Th>Listing</Th>
              <Th>Change</Th>
              <Th>Why</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {stopped.map((j) => (
              <tr key={j.id}>
                <Td className="tnum whitespace-nowrap text-ink-2">{ukDateTime(j.finished_at ?? j.created_at)}</Td>
                <Td>{channelName(j.channel)}</Td>
                <Td className="max-w-xs truncate">
                  {j.product_id ? (
                    <a href={`/app/catalogue/${j.product_id}`} className="underline-offset-4 hover:underline">
                      {j.product_title ?? j.listing_title ?? j.external_listing_id}
                    </a>
                  ) : (
                    (j.listing_title ?? j.external_listing_id)
                  )}
                </Td>
                <Td>{describeChange(j.kind, j.desired)}</Td>
                <Td className="max-w-sm t-small text-bad-ink">{describeError(j.last_error) || "Stopped"}</Td>
                <Td>
                  <form action={retryJob}>
                    <input type="hidden" name="jobId" value={j.id} />
                    <Button type="submit" tone="tertiary" size="sm">
                      Retry
                    </Button>
                  </form>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <Empty>Nothing stopped. Every update either went through or is still being sent.</Empty>
      )}

      <h2 className="t-h4 mt-10 mb-3 text-ink">Recent updates</h2>
      {jobs.data?.length ? (
        <Table>
          <thead>
            <tr>
              <Th>When</Th>
              <Th>Marketplace</Th>
              <Th>Listing</Th>
              <Th>Change</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {jobs.data.map((j) => {
              const acct = j.channel_accounts as {
                channel: string;
                display_name: string;
                sync_enabled: boolean;
                status: string;
                deleted_at: string | null;
              } | null;
              const listing = j.channel_listings as {
                external_listing_id: string;
                title_snapshot: string | null;
              } | null;
              const { badge, held } = jobBadge(
                { status: j.status, kind: j.kind, stillStopped: stoppedIds.has(j.id) },
                acct
                  ? {
                      name: channelName(acct.channel),
                      syncEnabled: acct.sync_enabled,
                      status: acct.status,
                      removed: acct.deleted_at !== null,
                    }
                  : null,
              );
              // The web's badge has a yellow where the shared tone says orange.
              const st = { ...badge, tone: badge.tone === "orange" ? ("yellow" as const) : badge.tone };
              return (
                <tr key={j.id}>
                  <Td className="tnum whitespace-nowrap text-ink-2">{ukDateTime(j.created_at)}</Td>
                  <Td>{acct ? channelName(acct.channel) : ""}</Td>
                  <Td className="max-w-xs truncate">{listing?.title_snapshot ?? listing?.external_listing_id}</Td>
                  <Td>{describeChange(j.kind, j.desired as { quantity?: number } | null)}</Td>
                  <Td>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {held ? <span className="ml-2 t-small text-ink-2">{held}</span> : null}
                    {j.status === "failed" && !held ? (
                      <span className="ml-2 t-small text-ink-2">
                        Tried {j.attempts} time{j.attempts === 1 ? "" : "s"}, trying again at{" "}
                        {ukTime(j.next_attempt_at)}
                      </span>
                    ) : null}
                    {j.status === "dead" && stoppedIds.has(j.id) && j.last_error ? (
                      <div className="mt-1 t-small text-bad-ink">{describeError(j.last_error)}</div>
                    ) : null}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <Empty>
          No updates yet. Mastore sends one to a marketplace whenever stock, a price or a listing changes, and each
          shows here.
        </Empty>
      )}
    </div>
  );
}
