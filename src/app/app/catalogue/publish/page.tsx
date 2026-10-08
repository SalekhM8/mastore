import Link from "next/link";
import { Card, Notice, PageHeader } from "@/components/ui";
import { type ChannelPlan, planProduct } from "@/jobs/listing-plan";
import { requireWorkspace } from "@/lib/workspace";
import { publishMany } from "../publish-actions";

/** Plan many products at once, a few at a time so marketplaces are not flooded. */
async function planAll(workspaceId: string, ids: string[]) {
  const out: { id: string; title: string; plans: ChannelPlan[] }[] = [];
  const queue = [...ids];
  async function worker() {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const r = await planProduct(workspaceId, id);
      if (r) out.push({ id, title: r.product.title, plans: r.plans });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  return ids.map((id) => out.find((o) => o.id === id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
}

function cell(p: ChannelPlan): { text: string; tone: string; publishable: boolean } {
  const l = p.listing;
  if (l?.status === "active" && !l.externalId.startsWith("pending:"))
    return { text: "Live", tone: "text-ok", publishable: false };
  if (l?.status === "pending") return { text: "Publishing…", tone: "text-naval", publishable: false };
  if (p.unavailable) return { text: "Coming next", tone: "text-ink-muted", publishable: false };
  if (p.ready) return { text: "✓ Ready", tone: "text-ok", publishable: true };
  const why = [...p.problems, ...p.missing.map((m) => m.label ?? m.name)];
  return {
    text: `Needs: ${why.slice(0, 2).join(", ")}${why.length > 2 ? "…" : ""}`,
    tone: "text-bad",
    publishable: false,
  };
}

export default async function BulkPublishPage(props: PageProps<"/app/catalogue/publish">) {
  const { workspace } = await requireWorkspace();
  const sp = await props.searchParams;
  const raw = sp.ids;
  const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 100);
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  if (ids.length === 0) {
    return (
      <div>
        <PageHeader eyebrow="Catalogue" title="Publish many" description="Tick products in the catalogue first." />
        <Link href="/app/catalogue" className="text-mineral underline">
          Back to catalogue
        </Link>
      </div>
    );
  }
  const rows = await planAll(workspace.id, ids);
  const channels = rows[0]?.plans.map((p) => ({ accountId: p.accountId, label: p.label, name: p.accountName })) ?? [];
  const readyCount = rows.reduce((n, r) => n + r.plans.filter((p) => cell(p).publishable).length, 0);
  return (
    <div>
      <PageHeader
        eyebrow="Catalogue"
        title="Publish many"
        description="Every product against every connected shop. Ready ones publish in one click; anything that needs a detail links to that product."
      />
      {notice ? <Notice>{notice}</Notice> : null}
      <form action={publishMany}>
        {ids.map((id) => (
          <input key={id} type="hidden" name="ids" value={id} />
        ))}
        <Card strong className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-concrete/60 text-left text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-3">Product</th>
                {channels.map((c) => (
                  <th key={c.accountId} className="px-4 py-3">
                    {c.label}
                    <div className="font-normal normal-case tracking-normal">{c.name}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-concrete/40">
                  <td className="max-w-xs truncate px-4 py-3 font-medium">
                    <Link href={`/app/catalogue/${r.id}`} className="text-naval hover:underline">
                      {r.title}
                    </Link>
                  </td>
                  {r.plans.map((p) => {
                    const c = cell(p);
                    return (
                      <td key={p.accountId} className="px-4 py-3">
                        <div className="flex items-start gap-2">
                          {c.publishable ? (
                            <input
                              type="checkbox"
                              name="pairs"
                              value={`${r.id}:${p.accountId}`}
                              defaultChecked
                              className="mt-0.5 h-4 w-4 accent-structural"
                              aria-label={`Publish ${r.title} to ${p.label}`}
                            />
                          ) : null}
                          <span className={`text-xs ${c.tone}`}>
                            {c.publishable ? c.text : <Link href={`/app/catalogue/${r.id}`}>{c.text}</Link>}
                          </span>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={readyCount === 0}
            className="rounded-xl bg-structural px-5 py-2 text-sm font-semibold text-naval hover:bg-structural-600 disabled:opacity-50"
          >
            Publish {readyCount} ready listing{readyCount === 1 ? "" : "s"}
          </button>
        </div>
      </form>
    </div>
  );
}
