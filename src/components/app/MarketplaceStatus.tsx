import { IconAlert, IconExternal, IconSync } from "@/components/ui/icons";

/**
 * What a marketplace says about one listing, in one place: what is wrong, the one place to fix it,
 * and that Mastore will notice the fix by itself. Used on "Listed on" and "Sell on".
 */
export function MarketplaceProblem({
  label,
  message,
  action,
  watching = true,
}: {
  /** The marketplace, e.g. "Amazon". */
  label: string;
  message: string;
  action?: { label: string; url: string } | undefined;
  /** False before publishing, when there is nothing for Mastore to watch yet. */
  watching?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-[var(--radius-field)] bg-warn-tint px-4 py-3 text-warn-ink">
      <div className="flex items-start gap-2.5">
        <IconAlert size={18} className="mt-0.5 flex-none" />
        <p className="t-small text-ink">{message}</p>
      </div>
      {action || watching ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-7">
          {action ? (
            <a href={action.url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
              {action.label} <IconExternal size={16} />
            </a>
          ) : null}
          {watching ? (
            <span className="t-small text-ink-2">
              Mastore checks {label} every 2 minutes and updates this page by itself.
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Each marketplace's own check of a new listing: what is normal, and when waiting stops being normal.
 * Amazon took 75 minutes for a first new-condition offer on 20 Oct 2026 and shows no progress while it works.
 */
const WAIT: Record<string, { normal: string; stuckAfterHours: number }> = {
  Amazon: { normal: "A new Amazon listing can take an hour or two before buyers can buy it", stuckAfterHours: 3 },
  "TikTok Shop": {
    normal: "TikTok usually reviews a new product within a few hours, sometimes up to a day",
    stuckAfterHours: 48,
  },
};

function at(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
  });
}

/**
 * A listing the marketplace accepted but has not opened to buyers yet. Says when it was accepted and
 * what is normal; past that, says so plainly and gives the details the marketplace's support needs.
 */
export function MarketplaceWaiting({
  label,
  since,
  reference,
}: {
  label: string;
  /** When the marketplace accepted it. */
  since?: string | undefined;
  /** What the marketplace's support needs to find it, e.g. "SKU MAS-84A88F, ASIN 1036979954". */
  reference?: string | undefined;
}) {
  const w = WAIT[label] ?? {
    normal: `${label} checks every new listing before buyers can see it`,
    stuckAfterHours: 24,
  };
  const hours = since ? (Date.now() - new Date(since).getTime()) / 3_600_000 : 0;
  if (since && hours >= w.stuckAfterHours) {
    return (
      <MarketplaceProblem
        label={label}
        message={`${label} accepted this on ${at(since)} but has not opened it to buyers, and has not said why. Ask ${label}'s seller support${reference ? ` with ${reference}` : ""}, accepted ${at(since)}.`}
      />
    );
  }
  return (
    <p className="flex items-start gap-2.5 t-small text-ink-2">
      <IconSync size={18} className="mt-0.5 flex-none text-orange-600" />
      <span>
        {since ? `${label} accepted this on ${at(since)}. ` : ""}
        {w.normal}, and {label} shows no progress meanwhile. Mastore checks every 2 minutes and this page updates by
        itself the moment buyers can buy it.
      </span>
    </p>
  );
}
