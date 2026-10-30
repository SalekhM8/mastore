import Link from "next/link";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { PublishSelectedButton } from "@/components/app/PublishSelectedButton";
import { ButtonLink, Card, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import type { ChannelPlan } from "@/jobs/listing-plan";
import { planAll, publishCell } from "@/lib/operations/publish-many";
import { ownerToAsk, requireWorkspace } from "@/lib/workspace";
import { publishMany } from "../publish-actions";

const TONE = {
  ok: "text-ok-ink",
  ink: "text-ink",
  ink2: "text-ink-2",
  bad: "font-medium text-bad-ink",
  warn: "font-medium text-warn-ink",
} as const;

function cell(p: ChannelPlan): { text: string; tone: string; publishable: boolean } {
  const c = publishCell(p);
  return { ...c, tone: TONE[c.tone] };
}

export default async function BulkPublishPage(props: PageProps<"/app/catalogue/publish">) {
  const { workspace, role } = await requireWorkspace();
  const sp = await props.searchParams;
  const raw = sp.ids;
  const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 100);
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  if (ids.length === 0) {
    return (
      <div>
        <PageHeader eyebrow="Products" title="Publish many" description="Tick products on the Products page first." />
        <ButtonLink href="/app/catalogue" tone="tertiary">
          Back to products
        </ButtonLink>
      </div>
    );
  }
  const rows = await planAll(workspace.id, ids);
  const channels = rows[0]?.plans.map((p) => ({ accountId: p.accountId, label: p.label, name: p.accountName })) ?? [];
  const readyCount = rows.reduce((n, r) => n + r.plans.filter((p) => cell(p).publishable).length, 0);
  if (channels.length === 0) {
    return (
      <div>
        <PageHeader eyebrow="Products" title="Publish many" />
        <Card>
          <p className="text-ink">No marketplaces are connected yet, so there is nowhere to publish to.</p>
          {role === "owner" ? (
            <ButtonLink href="/app/channels" className="mt-4">
              Connect a marketplace
            </ButtonLink>
          ) : (
            <p className="mt-2 t-small text-ink-2">
              Ask {await ownerToAsk(workspace.id)} to connect one on Marketplaces.
            </p>
          )}
        </Card>
      </div>
    );
  }
  return (
    <div>
      <PageHeader
        eyebrow="Products"
        title="Publish many"
        description="Every product against every connected marketplace. Ready ones publish in one click; anything that needs a detail links to that product."
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      <form action={publishMany}>
        {ids.map((id) => (
          <input key={id} type="hidden" name="ids" value={id} />
        ))}
        <Table>
          <thead>
            <tr>
              <Th>Product</Th>
              {channels.map((c) => (
                <Th key={c.accountId}>
                  {c.label}
                  <div className="t-small font-normal text-ink-3">{c.name}</div>
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="max-w-xs truncate font-medium">
                  <Link href={`/app/catalogue/${r.id}`} className="text-ink hover:text-orange-600">
                    {r.title}
                  </Link>
                </Td>
                {r.plans.map((p) => {
                  const c = cell(p);
                  return (
                    <Td key={p.accountId}>
                      <div className="flex items-start gap-2">
                        {c.publishable ? (
                          <input
                            type="checkbox"
                            name="pairs"
                            value={`${r.id}:${p.accountId}`}
                            defaultChecked
                            className="mt-0.5"
                            aria-label={`Publish ${r.title} to ${p.label}`}
                          />
                        ) : null}
                        <span className={`t-small ${c.tone}`}>
                          {c.publishable ? c.text : <Link href={`/app/catalogue/${r.id}`}>{c.text}</Link>}
                        </span>
                      </div>
                    </Td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </Table>
        <div className="glass sticky bottom-3 z-10 mt-4 flex items-center justify-end gap-3 rounded-[16px] px-4 py-3">
          <PublishSelectedButton initial={readyCount} />
        </div>
      </form>
    </div>
  );
}
