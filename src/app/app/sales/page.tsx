import { Suspense } from "react";
import { CancelRequests } from "@/components/app/CancelRequests";
import { ButtonLink, Card, ChannelChip, channelName, PageHeader, SectionTitle } from "@/components/ui";
import { salesSummary } from "@/db/sales";
import { ownerEmail } from "@/db/team";
import { currentPlan } from "@/domain/billing";
import { hasFeature, planFor } from "@/domain/plans";
import { requireWorkspace } from "@/lib/workspace";

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];

function money(minor: number): string {
  return `£${(minor / 100).toLocaleString("en-GB", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "+12%" against the previous period, or nothing when there is no previous figure to compare. */
function change(now: number, before: number): { text: string; up: boolean } | null {
  if (before === 0) return null;
  const pct = Math.round(((now - before) / before) * 100);
  return { text: `${pct >= 0 ? "+" : ""}${pct}% on the previous period`, up: pct >= 0 };
}

function dayLabel(iso: string, long = false): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString(
    "en-GB",
    long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" },
  );
}

export default async function SalesPage(props: PageProps<"/app/sales">) {
  const { workspace, billing, role } = await requireWorkspace();
  const sp = await props.searchParams;
  const days: Period = PERIODS.includes(Number(sp.days) as Period) ? (Number(sp.days) as Period) : 30;
  const plan = currentPlan(billing);

  if (!hasFeature(plan, "dashboard")) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow="Insights" title="Sales" />
        <Suspense fallback={null}>
          <CancelRequests workspaceId={workspace.id} back="/app/sales" />
        </Suspense>
        <Card>
          <h2 className="text-[17px] font-semibold text-ink">The Sales page is on {planFor("dashboard").name}</h2>
          <p className="mt-1 text-ink-2">
            Revenue, orders and best sellers by marketplace, compared with the period before. Your weekly sales email
            carries on as normal on Starter.
          </p>
          {role === "owner" ? (
            <ButtonLink href="/app/billing" className="mt-4">
              See plans
            </ButtonLink>
          ) : (
            <p className="mt-4 t-small text-ink-2">
              Ask {(await ownerEmail(workspace.id)) ?? "the workspace owner"} to upgrade.
            </p>
          )}
        </Card>
      </div>
    );
  }

  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const before = new Date(from.getTime() - days * 86_400_000);
  const [s, prev] = await Promise.all([salesSummary(workspace.id, from, to), salesSummary(workspace.id, before, from)]);
  const max = Math.max(1, ...s.daily.map((d) => d.revenueMinor));
  const best = s.byMarketplace[0];

  const tiles = [
    { label: "Revenue", value: money(s.revenueMinor), delta: change(s.revenueMinor, prev.revenueMinor) },
    { label: "Orders", value: s.orders.toLocaleString("en-GB"), delta: change(s.orders, prev.orders) },
    { label: "Items sold", value: s.units.toLocaleString("en-GB"), delta: change(s.units, prev.units) },
    {
      label: "Last units sold safely",
      value: s.overSellsPrevented.toLocaleString("en-GB"),
      delta: null,
      hint: "Sales of your last one. Mastore took it off your other marketplaces straight away, so it could not sell twice",
    },
  ];

  return (
    <div>
      <PageHeader
        eyebrow="Insights"
        title="Sales"
        description="Item prices before marketplace fees and postage. Cancelled and returned items are taken off."
        actions={
          <div className="inline-flex rounded-full border border-line bg-surface p-1">
            {PERIODS.map((p) => (
              <a
                key={p}
                href={`/app/sales?days=${p}`}
                aria-current={p === days ? "true" : undefined}
                className={`rounded-full px-4 py-2 t-small font-semibold transition-colors ${p === days ? "bg-ink text-white" : "text-ink-2 hover:text-ink"}`}
              >
                {p} days
              </a>
            ))}
          </div>
        }
      />
      <Suspense fallback={null}>
        <CancelRequests workspaceId={workspace.id} back="/app/sales" />
      </Suspense>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="card p-5" title={"hint" in t ? t.hint : undefined}>
            <div className="t-small text-ink-2">{t.label}</div>
            <div className="tnum mt-2 text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink">
              {t.value}
            </div>
            {t.delta ? (
              <div className={`mt-2 t-small font-medium ${t.delta.up ? "text-ok-ink" : "text-bad-ink"}`}>
                {t.delta.text}
              </div>
            ) : "hint" in t ? (
              <div className="mt-2 t-small text-ink-3">{t.hint}</div>
            ) : (
              <div className="mt-2 t-small text-ink-3">No earlier figures yet</div>
            )}
          </div>
        ))}
      </div>

      <div className="mt-8">
        <SectionTitle>Revenue by day</SectionTitle>
      </div>
      <div className="card p-5">
        {s.revenueMinor === 0 ? (
          <p className="py-10 text-center text-ink-2">
            No sales in the last {days} days yet. They appear here as they happen.
          </p>
        ) : (
          <>
            <div
              className="flex h-48 items-end gap-[2px]"
              role="img"
              aria-label={`Revenue by day for the last ${days} days`}
            >
              {s.daily.map((d) => (
                <div key={d.day} className="group relative flex h-full min-w-0 flex-1 items-end">
                  <div
                    className="w-full rounded-t-[4px] bg-orange-600 transition-opacity group-hover:opacity-80"
                    style={{
                      height: d.revenueMinor === 0 ? "2px" : `${Math.max(2, (d.revenueMinor / max) * 100)}%`,
                      opacity: d.revenueMinor === 0 ? 0.25 : undefined,
                    }}
                  />
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-[10px] bg-ink px-3 py-2 text-[13px] text-white shadow-[var(--shadow-lift)] group-hover:block">
                    <div className="font-semibold">{dayLabel(d.day, true)}</div>
                    <div className="tnum">
                      {money(d.revenueMinor)} · {d.units} item{d.units === 1 ? "" : "s"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between border-t border-line pt-2 t-small text-ink-3">
              <span>{dayLabel(s.daily[0]?.day ?? "")}</span>
              <span>Peak {money(max)}</span>
              <span>{dayLabel(s.daily.at(-1)?.day ?? "")}</span>
            </div>
            <table className="sr-only">
              <caption>Revenue by day</caption>
              <tbody>
                {s.daily.map((d) => (
                  <tr key={d.day}>
                    <th>{d.day}</th>
                    <td>{money(d.revenueMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section>
          <SectionTitle>By marketplace</SectionTitle>
          <div className="card divide-y divide-line">
            {s.byMarketplace.length === 0 ? (
              <p className="p-5 text-ink-2">Nothing sold yet in this period.</p>
            ) : (
              s.byMarketplace.map((m) => (
                <div key={m.channel} className="p-5">
                  <div className="flex items-center justify-between gap-3">
                    <ChannelChip channel={m.channel} label />
                    <span className="tnum font-semibold text-ink">{money(m.revenueMinor)}</span>
                  </div>
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-sunk">
                    <div
                      className="h-full rounded-full bg-orange-600"
                      style={{ width: `${s.revenueMinor ? Math.round((m.revenueMinor / s.revenueMinor) * 100) : 0}%` }}
                    />
                  </div>
                  <div className="mt-2 t-small text-ink-2">
                    {m.orders} order{m.orders === 1 ? "" : "s"} · {m.units} item{m.units === 1 ? "" : "s"} ·{" "}
                    {s.revenueMinor ? Math.round((m.revenueMinor / s.revenueMinor) * 100) : 0}% of revenue
                  </div>
                </div>
              ))
            )}
          </div>
          {best ? (
            <p className="mt-3 t-small text-ink-2">
              {channelName(best.channel)} made the most this period, {money(best.revenueMinor)}.
            </p>
          ) : null}
        </section>
        <section>
          <SectionTitle>Best sellers</SectionTitle>
          <div className="card divide-y divide-line">
            {s.bestSellers.length === 0 ? (
              <p className="p-5 text-ink-2">Your best sellers will show here.</p>
            ) : (
              s.bestSellers.map((b, i) => (
                <a
                  key={b.productId ?? i}
                  href={b.productId ? `/app/catalogue/${b.productId}` : undefined}
                  className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-sunk"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="tnum w-5 flex-none t-small text-ink-3">{i + 1}</span>
                    <span className="truncate text-ink">{b.title}</span>
                  </span>
                  <span className="tnum flex-none t-small text-ink-2">
                    {b.units} sold · {money(b.revenueMinor)}
                  </span>
                </a>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
