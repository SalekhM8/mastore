import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CancelRequests } from "@/components/app/CancelRequests";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { MarketplaceTrouble } from "@/components/app/MarketplaceTrouble";
import { ReviewPrompt } from "@/components/app/ReviewPrompt";
import { ButtonLink, Empty, Notice, PageHeader, SectionTitle, Stat } from "@/components/ui";
import { IconAlert, IconBell, IconLink, IconSync, IconTag } from "@/components/ui/icons";
import { countSyncedListings } from "@/db/listings";
import { countOpenProblems } from "@/db/ops";
import { countStoppedUpdates, countWaitingUpdates } from "@/db/push-jobs";
import { listMembers } from "@/db/team";
import { waitingCount } from "@/lib/operations/review";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { supabaseServer } from "@/lib/supabase/server";
import { ownerToAsk, requireWorkspace } from "@/lib/workspace";
import { ACTIVITY_SELECT, ActivityList, toActivityRow } from "./sync/ActivityList";

export default async function OverviewPage(props: PageProps<"/app">) {
  const { workspace, role } = await requireWorkspace();
  // Signed in after starting a shop install from a marketplace's app store: finish that first. Owners only:
  // a member is refused there, and sending them back would loop.
  if (role === "owner" && (await cookies()).get(PENDING_CONNECT_COOKIE)?.value) redirect("/connect/confirm");
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const supabase = await supabaseServer();
  const ws = workspace.id;

  const [accounts, listings, openProblems, queued, stopped, returnsWaiting, toCheck, activity, members] =
    await Promise.all([
      supabase
        .from("channel_accounts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ws)
        .is("deleted_at", null),
      countSyncedListings(ws),
      // The same count as Home, Orders and the weekly email (src/db/ops.ts).
      countOpenProblems(ws),
      countWaitingUpdates(ws),
      countStoppedUpdates(ws),
      supabase
        .from("return_requests")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ws)
        .eq("status", "pending"),
      waitingCount(ws),
      supabase
        .from("activity_log")
        .select(ACTIVITY_SELECT)
        .eq("workspace_id", ws)
        .order("created_at", { ascending: false })
        .limit(30),
      // With a team, each change made by a person says who made it.
      listMembers(ws),
    ]);

  const emailOf = new Map(members.length > 1 ? members.map((m) => [m.user_id, m.email ?? ""]) : []);
  const rows = (activity.data ?? []).map((r) => toActivityRow(r, emailOf));
  const problems = openProblems;
  const ask = role === "owner" ? null : await ownerToAsk(ws);
  const returns = returnsWaiting.count ?? 0;

  return (
    <div>
      <PageHeader eyebrow="Dashboard" title={workspace.name} />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {/* Each banner shows when it is ready; neither holds up the numbers below. */}
      <Suspense fallback={null}>
        <ReviewPrompt workspaceId={workspace.id} />
      </Suspense>
      <Suspense fallback={null}>
        <CancelRequests workspaceId={workspace.id} />
      </Suspense>
      <Suspense fallback={null}>
        <MarketplaceTrouble workspaceId={workspace.id} />
      </Suspense>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <Stat label="Marketplaces" value={accounts.count ?? 0} href="/app/channels" icon={<IconLink size={24} />} />
        <Stat label="Listings synced" value={listings} href="/app/catalogue" icon={<IconTag size={24} />} />
        {toCheck > 0 ? (
          <Stat
            label="Imported listings to check"
            value={toCheck}
            href="/app/catalogue/review"
            icon={<IconTag size={24} />}
            tone="warn"
          />
        ) : null}
        <Stat label="Updates waiting" value={queued} href="/app/sync" icon={<IconSync size={24} />} />
        <Stat
          label="Stopped updates"
          value={stopped}
          href="/app/sync#attention"
          icon={<IconAlert size={24} />}
          tone={stopped > 0 ? "bad" : "default"}
        />
        <Stat
          label="Problems"
          value={problems}
          href="/app/sync#problems"
          icon={<IconBell size={24} />}
          tone={problems > 0 ? "warn" : "default"}
        />
        {returns > 0 ? (
          <Stat
            label="Returns to decide"
            value={returns}
            href="/app/returns"
            icon={<IconAlert size={24} />}
            tone="warn"
          />
        ) : null}
      </div>

      <div className="mt-10">
        <SectionTitle
          actions={
            rows.length > 0 ? (
              <ButtonLink href="/app/sync/activity" tone="tertiary" size="sm">
                See all activity
              </ButtonLink>
            ) : null
          }
        >
          Activity
        </SectionTitle>
      </div>
      {rows.length === 0 ? (
        <Empty
          title="No activity yet"
          icon={<IconSync size={40} />}
          action={
            role === "owner" ? (
              <ButtonLink href="/app/channels" size="sm">
                Connect a marketplace
              </ButtonLink>
            ) : undefined
          }
        >
          Sales, stock changes and every update Mastore sends will show up here as they happen.
          {role === "owner"
            ? ""
            : ` Nothing will until a marketplace is connected, which only the workspace owner can do. Ask ${ask} to connect one.`}
        </Empty>
      ) : (
        <ActivityList rows={rows} />
      )}
    </div>
  );
}
