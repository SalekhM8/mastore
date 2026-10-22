import { IconAlert, IconExternal, IconSync } from "@/components/ui/icons";
import { marketplaceWaiting } from "@/domain/listings/status";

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
  const w = marketplaceWaiting(label, since, reference);
  if (w.stuck) return <MarketplaceProblem label={label} message={w.text} />;
  return (
    <p className="flex items-start gap-2.5 t-small text-ink-2">
      <IconSync size={18} className="mt-0.5 flex-none text-orange-600" />
      <span>{w.text}</span>
    </p>
  );
}
