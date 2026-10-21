import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, Card, Empty, Notice, PageHeader } from "@/components/ui";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { supabaseServer } from "@/lib/supabase/server";
import { ukDateTime } from "@/lib/time";
import { requireWorkspace } from "@/lib/workspace";
import { decideReturn } from "./actions";

/** Returns wait here until the seller decides whether the item goes back on sale. */
export default async function ReturnsPage(props: PageProps<"/app/returns">) {
  const { workspace } = await requireWorkspace();
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const supabase = await supabaseServer();
  const { data } = await supabase
    .from("return_requests")
    .select(
      "id, quantity, reason, status, occurred_at, decided_at, external_order_id, channel_accounts(channel, display_name), skus(sku, products(title))",
    )
    .eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false })
    .limit(200);
  type Row = {
    id: string;
    quantity: number;
    reason: string | null;
    status: string;
    occurred_at: string;
    decided_at: string | null;
    external_order_id: string;
    channel_accounts: { channel: keyof typeof CHANNEL_LABEL; display_name: string } | null;
    skus: { sku: string; products: { title: string } | null } | null;
  };
  const rows = (data ?? []) as unknown as Row[];
  const pending = rows.filter((r) => r.status === "pending");
  const done = rows.filter((r) => r.status !== "pending");
  const line = (r: Row) => (
    <div className="flex flex-col">
      <span className="font-medium text-ink">{r.skus?.products?.title ?? r.skus?.sku ?? "Unknown item"}</span>
      <span className="t-small text-ink-2">
        {r.channel_accounts ? CHANNEL_LABEL[r.channel_accounts.channel] : ""} · order {r.external_order_id} · ×
        {r.quantity} · {ukDateTime(r.occurred_at)}
        {r.reason ? ` · ${r.reason}` : ""}
      </span>
    </div>
  );
  return (
    <div>
      <PageHeader
        eyebrow="Orders"
        title="Returns"
        description="A returned item only goes back on sale when you say so, in case it came back damaged. Cancellations before dispatch restock on their own."
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {pending.length === 0 ? (
        <Empty>No returns waiting for you.</Empty>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-line">
            {pending.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                {line(r)}
                <form action={decideReturn} className="flex gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <Button type="submit" name="decision" value="restock" size="sm">
                    Put back on sale
                  </Button>
                  <Button type="submit" name="decision" value="keep" tone="tertiary" size="sm">
                    Don't restock
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {done.length ? (
        <>
          <h2 className="t-h4 mt-10 mb-3 text-ink">Decided</h2>
          <Card className="p-0">
            <ul className="divide-y divide-line">
              {done.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 text-sm">
                  {line(r)}
                  <span className="t-small text-ink-2">
                    {r.status === "restocked" ? "Put back on sale" : "Not restocked"}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : null}
    </div>
  );
}
