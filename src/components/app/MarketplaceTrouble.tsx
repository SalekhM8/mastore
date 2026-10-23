import Link from "next/link";
import { IconAlert } from "@/components/ui/icons";
import { marketplaceTrouble } from "@/lib/channel-status";

/**
 * A marketplace that is connected but failing a check (say, Mastore can't read its orders), shown
 * where the seller looks first rather than only on Marketplaces. Clears by itself once a check passes.
 */
export async function MarketplaceTrouble({ workspaceId }: { workspaceId: string }) {
  const trouble = await marketplaceTrouble(workspaceId);
  if (trouble.length === 0) return null;
  return (
    <div role="status" className="mb-6 rounded-[var(--radius-field)] bg-warn-tint px-4 py-3">
      <div className="flex items-start gap-2.5">
        <IconAlert size={18} className="mt-0.5 flex-none text-warn-ink" />
        <div>
          <p className="font-semibold text-ink">
            {trouble.map((t) => t.channelName).join(" and ")} {trouble.length === 1 ? "is" : "are"} having trouble
          </p>
          <ul className="mt-1 t-small text-ink-2">
            {trouble.flatMap((t) =>
              t.lines.map((l) => (
                <li key={`${t.accountId}-${l}`}>
                  {t.channelName}: {l}
                </li>
              )),
            )}
          </ul>
          <p className="mt-1 t-small text-ink-3">
            Mastore checks again every 3 hours and this goes once the check passes.{" "}
            <Link href="/app/channels" className="font-semibold text-ink underline underline-offset-4">
              Check it now on Marketplaces
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
