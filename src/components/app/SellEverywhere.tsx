"use client";

import { useRef, useState } from "react";
import { MarketplaceProblem } from "@/components/app/MarketplaceStatus";
import { Badge } from "@/components/ui";
import { IconArrowRight } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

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
  /** Where each filled value came from: saved, product, title, shop_default or not_applicable. */
  sources?: Record<string, string>;
  missing: string[];
  problems: string[];
  blocker?: { message: string; action?: { label: string; url: string }; badge?: string };
  listing: {
    status: string;
    externalId: string;
    /** False for a listing that was on the marketplace before Mastore and is not synced yet. */
    managed?: boolean;
    error?: string;
    review?: {
      state: "processing" | "problem";
      message?: string;
      badge?: string;
      action?: { label: string; url: string };
    };
  } | null;
  ready: boolean;
  unavailable?: string;
  priceMinor: number;
  priceRule: string;
}

const input = "field";

/** A listing already on the marketplace that Mastore does not keep in sync. */
function unsynced(p: PlanView): boolean {
  return p.listing?.status === "active" && p.listing.managed === false;
}

/** How each source of a filled value is labelled, in the order they are shown. */
const SOURCE_LABEL: [string, string][] = [
  ["saved", "Your answers"],
  ["product", "From your product"],
  ["shop_default", "From your shop settings"],
  ["title", "Suggested from the title, check it"],
  ["not_applicable", "Marked as not applicable"],
];

function StatusPill({ p }: { p: PlanView }) {
  const l = p.listing;
  if (unsynced(p)) return <Badge tone="muted">Not synced by Mastore</Badge>;
  if (l?.status === "active" && l.review?.state === "processing")
    return <Badge tone="orange">Waiting for {p.label}</Badge>;
  if (l?.status === "active" && l.review?.state === "problem")
    return <Badge tone="warn">{l.review.badge ?? (l.review.action ? "Needs approval" : "Hidden from buyers")}</Badge>;
  if (l?.status === "active" && !l.externalId.startsWith("pending:")) return <Badge tone="ok">Live</Badge>;
  if (l?.status === "pending") return <Badge tone="orange">Publishing…</Badge>;
  if (l?.status === "error") return <Badge tone="bad">Failed</Badge>;
  if (p.unavailable) return <Badge tone="muted">Coming next</Badge>;
  if (p.blocker)
    return <Badge tone="warn">{p.blocker.badge ?? (p.blocker.action ? "Needs approval" : "Not allowed")}</Badge>;
  if (p.ready) return <Badge tone="ok">Ready</Badge>;
  const n = p.missing.length + p.problems.length;
  return (
    <Badge tone="warn">
      Needs {n} thing{n === 1 ? "" : "s"}
    </Badge>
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
        <span className="t-small font-semibold text-ink-2">{p.categoryLabel}</span>
        <span className={shown ? "text-ink" : "text-bad-ink"}>{shown?.name ?? "Not chosen"}</span>
        {p.canSearch ? (
          <button
            type="button"
            className="t-small font-semibold text-orange-600 underline-offset-4 hover:underline"
            onClick={() => setEditing((e) => !e)}
          >
            {editing ? "Close" : "Change"}
          </button>
        ) : null}
      </div>
      {editing ? (
        <div className="rounded-[12px] border border-line bg-surface p-2">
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
                  className="w-full rounded-[8px] px-3 py-2 text-left transition-colors hover:bg-orange-100 hover:text-orange-600"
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
            {results.length === 0 ? <li className="px-2 py-1.5 text-ink-2">No matches yet.</li> : null}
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
    <div className="flex flex-col gap-1 t-small">
      <label htmlFor={id} className={`font-semibold ${missing ? "text-bad-ink" : "text-ink-2"}`}>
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

function Row({ p, onPicked, ticked }: { p: PlanView; onPicked: () => void; ticked: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const live = p.listing?.status === "active" && !p.listing.externalId.startsWith("pending:");
  const pending = p.listing?.status === "pending";
  // A failed update on a listing the marketplace has is retried under Listed on, never published twice.
  const failedLive = p.listing?.status === "error" && !p.listing.externalId.startsWith("pending:");
  const selectable = !p.unavailable && !live && !pending && !p.blocker && !failedLive;
  const filled = p.requirements.filter((r) => p.values[r.name] && !p.missing.includes(r.name));
  const missingReqs = p.requirements.filter((r) => p.missing.includes(r.name));
  return (
    <li className="flex flex-col gap-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="checkbox"
          name="publish"
          value={p.accountId}
          defaultChecked={selectable && ticked}
          disabled={!selectable}
          aria-label={`Publish to ${p.label}`}
        />
        <div className="min-w-32">
          <div className="font-semibold text-ink">{p.label}</div>
          <div className="t-small text-ink-2">{p.accountName}</div>
        </div>
        <StatusPill p={p} />
        <span className="t-small text-ink-2">
          £{(p.priceMinor / 100).toFixed(2)}
          {p.priceRule !== "Same as your product price" ? ` (${p.priceRule})` : ""}
        </span>
        {p.listing?.status === "error" && p.listing.error ? (
          <span className="t-small text-bad-ink">{p.listing.error}</span>
        ) : null}
      </div>
      {!live && !pending && p.blocker ? (
        <div className="pl-7">
          <MarketplaceProblem label={p.label} message={p.blocker.message} action={p.blocker.action} watching={false} />
        </div>
      ) : null}
      {unsynced(p) ? (
        <p className="pl-7 t-small text-ink-2">
          Already listed on {p.label} before Mastore. Mastore does not change its stock yet: start syncing it under
          Listed on.
        </p>
      ) : null}
      {failedLive ? (
        <p className="pl-7 t-small text-ink-2">Already listed on {p.label}. Use Try again under Listed on.</p>
      ) : null}
      {p.unavailable ? (
        <p className="pl-7 t-small text-ink-2">{p.unavailable}</p>
      ) : live || failedLive ? null : (
        <div className="flex flex-col gap-3 pl-7">
          <CategoryChooser p={p} onPicked={onPicked} />
          {p.problems.length ? (
            <ul className="t-small text-bad-ink">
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
            <div className="t-small text-ink-2">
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
                  {SOURCE_LABEL.map(([source, heading]) => {
                    const group = filled.filter((r) => (p.sources?.[r.name] ?? "product") === source);
                    if (group.length === 0) return null;
                    return (
                      <div key={source} className={source === "title" ? "text-warn-ink" : undefined}>
                        {heading}:{" "}
                        {group
                          .slice(0, 6)
                          .map((r) => {
                            const v = p.values[r.name] as string;
                            const i = r.values?.indexOf(v) ?? -1;
                            return `${r.label ?? r.name}: ${i >= 0 && r.valueLabels?.[i] ? r.valueLabels[i] : v}`;
                          })
                          .join(" · ")}
                        {group.length > 6 ? ` · +${group.length - 6} more` : ""}
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="font-semibold text-orange-600 underline-offset-4 hover:underline"
                    onClick={() => setShowAll(true)}
                  >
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
 * filled in. Every ready shop starts ticked; the seller fixes only what is flagged and publishes once.
 */
export function SellEverywhere({
  productId,
  plans,
  action,
  keep = [],
  isOwner,
}: {
  productId: string;
  plans: PlanView[];
  action: (fd: FormData) => Promise<void>;
  /** Shops the seller had ticked before a category change reloaded the page. Otherwise every ready shop is ticked. */
  keep?: string[];
  /** Only the owner can connect a marketplace; a member is told who can. */
  isOwner?: boolean;
}) {
  const form = useRef<HTMLFormElement>(null);
  const intent = useRef<HTMLInputElement>(null);
  const saveAndReplan = () => {
    if (intent.current) intent.current.value = "replan";
    form.current?.requestSubmit();
  };
  if (plans.length === 0) {
    return (
      <p className="px-5 py-4 text-sm text-ink-2">
        No marketplaces connected yet.{" "}
        {isOwner === false ? (
          "Ask the workspace owner to connect one."
        ) : (
          <>
            <a href="/app/channels" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
              Connect one
            </a>
            .
          </>
        )}
      </p>
    );
  }
  return (
    <form ref={form} action={action}>
      <input type="hidden" name="productId" value={productId} />
      <input ref={intent} type="hidden" name="intent" value="publish" />
      <ul className="divide-y divide-line">
        {plans.map((p) => (
          <Row
            key={p.accountId}
            p={p}
            onPicked={saveAndReplan}
            ticked={keep.length ? keep.includes(p.accountId) : p.ready}
          />
        ))}
      </ul>
      {/* Publish dock: floating glass, so it stays in reach while the list scrolls under it. */}
      <div className="glass sticky bottom-3 z-10 m-3 flex flex-wrap items-center justify-end gap-3 rounded-[16px] px-4 py-3">
        <SubmitButton
          onClick={() => {
            if (intent.current) intent.current.value = "save";
          }}
          className="btn btn-tertiary"
          pending="Working…"
        >
          Save
        </SubmitButton>
        <SubmitButton
          onClick={() => {
            if (intent.current) intent.current.value = "publish";
          }}
          className="btn btn-primary"
          pending="Working…"
        >
          Publish to selected <IconArrowRight size={18} />
        </SubmitButton>
      </div>
    </form>
  );
}
