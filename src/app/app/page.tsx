import { ReviewPrompt } from "@/components/app/ReviewPrompt";
import { ButtonLink, Card, Empty, PageHeader, SectionTitle, Stat } from "@/components/ui";
import { IconAlert, IconBell, IconLink, IconSync, IconTag } from "@/components/ui/icons";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";

export default async function OverviewPage() {
  const { workspace } = await requireWorkspace();
  const supabase = await supabaseServer();
  const ws = workspace.id;

  const [accounts, listings, openIncidents, queued, dead, activity] = await Promise.all([
    supabase
      .from("channel_accounts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws)
      .is("deleted_at", null),
    supabase
      .from("channel_listings")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws)
      .eq("managed", true),
    supabase
      .from("incidents")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws)
      .neq("status", "resolved"),
    supabase
      .from("push_jobs")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ws)
      .in("status", ["queued", "running", "failed"]),
    supabase.from("push_jobs").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("status", "dead"),
    supabase
      .from("activity_log")
      .select("id, level, message, created_at")
      .eq("workspace_id", ws)
      .order("created_at", { ascending: false })
      .limit(30),
  ]);

  return (
    <div>
      <PageHeader eyebrow="Dashboard" title={workspace.name} />
      <ReviewPrompt workspaceId={workspace.id} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <Stat label="Marketplaces" value={accounts.count ?? 0} href="/app/channels" icon={<IconLink size={24} />} />
        <Stat label="Active listings" value={listings.count ?? 0} href="/app/catalogue" icon={<IconTag size={24} />} />
        <Stat label="Updates in flight" value={queued.count ?? 0} href="/app/sync" icon={<IconSync size={24} />} />
        <Stat
          label="Needs attention"
          value={dead.count ?? 0}
          href="/app/sync"
          icon={<IconAlert size={24} />}
          tone={(dead.count ?? 0) > 0 ? "bad" : "default"}
        />
        <Stat
          label="Open incidents"
          value={openIncidents.count ?? 0}
          href="/app/sync#incidents"
          icon={<IconBell size={24} />}
          tone={(openIncidents.count ?? 0) > 0 ? "warn" : "default"}
        />
      </div>

      <div className="mt-10">
        <SectionTitle>Activity</SectionTitle>
      </div>
      {(activity.data?.length ?? 0) === 0 ? (
        <Empty
          title="No activity yet"
          icon={<IconSync size={40} />}
          action={
            <ButtonLink href="/app/channels" size="sm">
              Connect a marketplace
            </ButtonLink>
          }
        >
          Sales, stock changes and every update Mastore sends will show up here as they happen.
        </Empty>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-line text-[15px]">
            {activity.data?.map((a) => (
              <li key={a.id} className="flex flex-col gap-1 px-5 py-3.5 sm:flex-row sm:gap-4">
                <span className="tnum w-40 shrink-0 t-small text-ink-3 sm:pt-px">
                  {new Date(a.created_at).toLocaleString("en-GB")}
                </span>
                <span
                  className={a.level === "error" ? "text-bad-ink" : a.level === "warn" ? "text-warn-ink" : "text-ink"}
                >
                  {a.message}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
