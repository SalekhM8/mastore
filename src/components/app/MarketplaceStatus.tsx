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

/** How long each marketplace's own check usually takes, as each one states it. */
const TYPICAL_WAIT: Record<string, string> = {
  Amazon: "usually within 15 minutes",
  "TikTok Shop": "usually within a few hours, sometimes up to a day",
};

export function MarketplaceWaiting({ label }: { label: string }) {
  return (
    <p className="flex items-start gap-2.5 t-small text-ink-2">
      <IconSync size={18} className="mt-0.5 flex-none text-orange-600" />
      <span>
        {label} checks every new listing before buyers see it, {TYPICAL_WAIT[label] ?? "usually within a few hours"}.
        Mastore checks every 2 minutes and this page updates by itself.
      </span>
    </p>
  );
}
