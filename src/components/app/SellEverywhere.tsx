"use client";

import { useRef, useState } from "react";

export interface PlanView {
  accountId: string;
  label: string;
  accountName: string;
  categoryLabel: string;
  category: { id: string; name: string } | null;
  suggestions: { id: string; name: string }[];
  canSearch: boolean;
  requirements: {
    name: string;
    label?: string;
    required: boolean;
    selectionOnly?: boolean;
    values?: string[];
    valueLabels?: string[];
  }[];
  values: Record<string, string>;
  missing: string[];
  problems: string[];
  listing: { status: string; externalId: string; error?: string } | null;
  ready: boolean;
  unavailable?: string;
  priceMinor: number;
  priceRule: string;
}

const input =
  "w-full rounded-lg border border-concrete bg-white px-2.5 py-1.5 text-sm text-naval outline-none focus:border-structural";

function StatusPill({ p }: { p: PlanView }) {
  const l = p.listing;
  if (l?.status === "active" && !l.externalId.startsWith("pending:"))
    return (
      <span className="rounded-full bg-ok/15 px-2 py-0.5 text-xs font-semibold text-ok">Live #{l.externalId}</span>
    );
  if (l?.status === "pending")
    return (
      <span className="rounded-full bg-structural/25 px-2 py-0.5 text-xs font-semibold text-naval">Publishing…</span>
    );
  if (l?.status === "error")
    return <span className="rounded-full bg-bad/15 px-2 py-0.5 text-xs font-semibold text-bad">Failed</span>;
  if (p.unavailable)
    return <span className="rounded-full bg-concrete px-2 py-0.5 text-xs text-ink-muted">Coming next</span>;
  if (p.ready) return <span className="rounded-full bg-ok/15 px-2 py-0.5 text-xs font-semibold text-ok">✓ Ready</span>;
  const n = p.missing.length + p.problems.length;
  return (
    <span className="rounded-full bg-structural/25 px-2 py-0.5 text-xs font-semibold text-naval">
      Needs {n} thing{n === 1 ? "" : "s"}
    </span>
  );
}

function CategoryChooser({ p, onPicked }: { p: PlanView; onPicked: () => void }) {
  const [editing, setEditing] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; name: string }[]>(p.suggestions.slice(0, 8));
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function search(text: string) {
    setQ(text);
    if (timer.current) clearTimeout(timer.current);
    if (text.trim().length < 2) {
      setResults(p.suggestions.slice(0, 8));
      return;
    }
    timer.current = setTimeout(async () => {
      try {
        const r = await fetch(`/api/categories?account=${p.accountId}&q=${encodeURIComponent(text)}`);
        const j = (await r.json()) as { results: { id: string; name: string }[] };
        setResults(j.results);
      } catch {
        setResults([]);
      }
    }, 250);
  }

  const shown = chosen ?? p.category;
  return (
    <div className="flex flex-col gap-1">
      <input type="hidden" name={`cat:${p.accountId}`} value={chosen ? `${chosen.id}|${chosen.name}` : ""} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs font-semibold uppercase tracking-wider text-ink-muted">{p.categoryLabel}</span>
        <span className={shown ? "text-naval" : "text-bad"}>{shown?.name ?? "Not chosen"}</span>
        {p.canSearch ? (
          <button type="button" className="text-xs text-mineral underline" onClick={() => setEditing((e) => !e)}>
            {editing ? "Close" : "Change"}
          </button>
        ) : null}
      </div>
      {editing ? (
        <div className="rounded-xl border border-concrete bg-white p-2">
          <input
            className={input}
            placeholder={
              p.categoryLabel === "Amazon product" ? "Search Amazon, or paste a barcode or ASIN" : "Search categories"
            }
            value={q}
            onChange={(e) => search(e.target.value)}
            autoComplete="off"
          />
          <ul className="mt-1 max-h-56 overflow-auto text-sm">
            {results.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-bone"
                  onClick={() => {
                    setChosen(r);
                    setEditing(false);
                    // A new category changes what the marketplace requires: save and re-plan straight away.
                    setTimeout(onPicked, 0);
                  }}
                >
                  {r.name}
                </button>
              </li>
            ))}
            {results.length === 0 ? <li className="px-2 py-1.5 text-ink-muted">No matches yet.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function Field({ p, r }: { p: PlanView; r: PlanView["requirements"][number] }) {
  const name = `val:${p.accountId}:${r.name}`;
  const current = p.values[r.name] ?? "";
  const label = r.label ?? r.name;
  const missing = p.missing.includes(r.name);
  const opts = r.values ?? [];
  const id = `f-${p.accountId}-${r.name}`.replace(/[^a-zA-Z0-9-]/g, "_");
  return (
    <div className="flex flex-col gap-1 text-xs">
      <label htmlFor={id} className={`font-semibold ${missing ? "text-bad" : "text-ink-muted"}`}>
        {label}
        {r.required ? " *" : ""}
      </label>
      {r.selectionOnly && opts.length ? (
        <select id={id} name={name} defaultValue={current} className={input}>
          <option value="">Choose</option>
          {opts.map((v, i) => (
            <option key={v} value={v}>
              {r.valueLabels?.[i] ?? v}
            </option>
          ))}
        </select>
      ) : (
        <>
          <input
            id={id}
            name={name}
            defaultValue={current}
            list={opts.length ? `${id}-list` : undefined}
            className={input}
          />
          {opts.length ? (
            <datalist id={`${id}-list`}>
              {opts.slice(0, 300).map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          ) : null}
        </>
      )}
    </div>
  );
}

function Row({ p, onPicked }: { p: PlanView; onPicked: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const live = p.listing?.status === "active" && !p.listing.externalId.startsWith("pending:");
  const pending = p.listing?.status === "pending";
  const selectable = !p.unavailable && !live && !pending;
  const filled = p.requirements.filter((r) => p.values[r.name] && !p.missing.includes(r.name));
  const missingReqs = p.requirements.filter((r) => p.missing.includes(r.name));
  return (
    <li className="flex flex-col gap-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="checkbox"
          name="publish"
          value={p.accountId}
          defaultChecked={selectable && p.ready}
          disabled={!selectable}
          className="h-4 w-4 accent-structural"
          aria-label={`Publish to ${p.label}`}
        />
        <div className="min-w-32">
          <div className="font-semibold text-naval">{p.label}</div>
          <div className="text-xs text-ink-muted">{p.accountName}</div>
        </div>
        <StatusPill p={p} />
        <span className="text-xs text-ink-muted">
          £{(p.priceMinor / 100).toFixed(2)}
          {p.priceRule !== "Same as your product price" ? ` (${p.priceRule})` : ""}
        </span>
        {p.listing?.status === "error" && p.listing.error ? (
          <span className="text-xs text-bad">{p.listing.error}</span>
        ) : null}
      </div>
      {p.unavailable ? (
        <p className="pl-7 text-xs text-ink-muted">{p.unavailable}</p>
      ) : live ? null : (
        <div className="flex flex-col gap-3 pl-7">
          <CategoryChooser p={p} onPicked={onPicked} />
          {p.problems.length ? (
            <ul className="text-xs text-bad">
              {p.problems.map((x) => (
                <li key={x}>• {x}</li>
              ))}
            </ul>
          ) : null}
          {missingReqs.length ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {missingReqs.map((r) => (
                <Field key={r.name} p={p} r={r} />
              ))}
            </div>
          ) : null}
          {filled.length ? (
            <div className="text-xs text-ink-muted">
              {showAll ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {p.requirements
                    .filter((r) => !p.missing.includes(r.name))
                    .map((r) => (
                      <Field key={r.name} p={p} r={r} />
                    ))}
                </div>
              ) : (
                <>
                  Filled from your product:{" "}
                  {filled
                    .slice(0, 6)
                    .map((r) => {
                      const v = p.values[r.name] as string;
                      const i = r.values?.indexOf(v) ?? -1;
                      return `${r.label ?? r.name}: ${i >= 0 && r.valueLabels?.[i] ? r.valueLabels[i] : v}`;
                    })
                    .join(" · ")}
                  {filled.length > 6 ? ` · +${filled.length - 6} more` : ""}{" "}
                  <button type="button" className="text-mineral underline" onClick={() => setShowAll(true)}>
                    Edit
                  </button>
                </>
              )}
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}

/**
 * "Sell on": every connected shop for this product, with Mastore's category and details already
 * filled in. The seller fixes only what is flagged, ticks channels, and publishes once.
 */
export function SellEverywhere({
  productId,
  plans,
  action,
}: {
  productId: string;
  plans: PlanView[];
  action: (fd: FormData) => Promise<void>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const intent = useRef<HTMLInputElement>(null);
  const saveAndReplan = () => {
    if (intent.current) intent.current.value = "save";
    form.current?.requestSubmit();
  };
  if (plans.length === 0) {
    return (
      <p className="px-5 py-4 text-sm text-ink-muted">
        No channels connected yet.{" "}
        <a href="/app/channels" className="text-mineral underline">
          Connect one
        </a>
        .
      </p>
    );
  }
  return (
    <form ref={form} action={action}>
      <input type="hidden" name="productId" value={productId} />
      <input ref={intent} type="hidden" name="intent" value="publish" />
      <ul className="divide-y divide-concrete/50">
        {plans.map((p) => (
          <Row key={p.accountId} p={p} onPicked={saveAndReplan} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-concrete/50 px-5 py-4">
        <button
          type="submit"
          onClick={() => {
            if (intent.current) intent.current.value = "save";
          }}
          className="rounded-xl border border-concrete bg-white px-4 py-2 text-sm font-semibold text-naval hover:bg-bone"
        >
          Save
        </button>
        <button
          type="submit"
          onClick={() => {
            if (intent.current) intent.current.value = "publish";
          }}
          className="rounded-xl bg-structural px-5 py-2 text-sm font-semibold text-naval hover:bg-structural-600"
        >
          Publish to selected
        </button>
      </div>
    </form>
  );
}
