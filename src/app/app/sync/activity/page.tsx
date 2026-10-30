import { ButtonLink, Empty, PageHeader } from "@/components/ui";
import { listMembers } from "@/db/team";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";
import { ACTIVITY_SELECT, ActivityList, toActivityRow } from "../ActivityList";

const PER_PAGE = 50;

/** Everything that has happened, newest first, a page at a time. */
export default async function ActivityPage(props: PageProps<"/app/sync/activity">) {
  const { workspace } = await requireWorkspace();
  const sp = await props.searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(typeof sp.page === "string" ? sp.page : "1", 10) || 1));
  const supabase = await supabaseServer();
  // One extra row says whether there is an older page.
  const { data } = await supabase
    .from("activity_log")
    .select(ACTIVITY_SELECT)
    .eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false })
    .range((page - 1) * PER_PAGE, page * PER_PAGE);
  const members = await listMembers(workspace.id);
  const emailOf = new Map(members.length > 1 ? members.map((m) => [m.user_id, m.email ?? ""]) : []);
  const rows = (data ?? []).slice(0, PER_PAGE).map((r) => toActivityRow(r, emailOf));
  const older = (data?.length ?? 0) > PER_PAGE;

  return (
    <div>
      <PageHeader
        eyebrow="Updates"
        title="All activity"
        description="Sales, stock changes and every update Mastore sent, newest first."
      />
      {rows.length === 0 ? (
        <Empty>
          {page === 1
            ? "No activity yet. Sales, stock changes and every update Mastore sends show here as they happen."
            : "Nothing older."}
        </Empty>
      ) : (
        <ActivityList rows={rows} />
      )}
      <div className="mt-4 flex gap-2">
        {page > 1 ? (
          <ButtonLink href={`/app/sync/activity?page=${page - 1}`} tone="tertiary" size="sm">
            Newer
          </ButtonLink>
        ) : null}
        {older ? (
          <ButtonLink href={`/app/sync/activity?page=${page + 1}`} tone="tertiary" size="sm">
            Older
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}
