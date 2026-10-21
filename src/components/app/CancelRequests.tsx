import { channelName } from "@/components/ui";
import { IconAlert } from "@/components/ui/icons";
import { pendingCancelRequests } from "@/db/sales";

/**
 * Orders the buyer asked to cancel that the marketplace has not confirmed yet. Shown on every plan:
 * posting one of these costs the seller the item and the postage.
 */
export async function CancelRequests({ workspaceId }: { workspaceId: string }) {
  const pending = await pendingCancelRequests(workspaceId);
  if (pending.length === 0) return null;
  return (
    <div role="alert" className="mb-6 rounded-[var(--radius-field)] bg-warn-tint px-4 py-3">
      <div className="flex items-start gap-2.5">
        <IconAlert size={18} className="mt-0.5 flex-none text-warn-ink" />
        <div>
          <p className="font-semibold text-ink">
            Don't post {pending.length === 1 ? "this order" : `these ${pending.length} orders`}: the buyer asked to
            cancel, and you need to cancel {pending.length === 1 ? "it" : "them"}
          </p>
          <ul className="mt-1 t-small text-ink-2">
            {pending.map((p) => (
              <li key={`${p.channel}-${p.orderId}`}>
                {channelName(p.channel)} order {p.orderId}
                {p.title ? ` · ${p.title}` : ""}
                {p.channel === "amazon"
                  ? ". Cancel it in Amazon Seller Central (Orders > Manage orders > Cancel order)."
                  : `. Cancel it on ${channelName(p.channel)}.`}
              </li>
            ))}
          </ul>
          <p className="mt-1 t-small text-ink-3">
            The marketplace does not cancel it for you. Once it confirms the cancellation, Mastore puts the stock back
            and this goes away.
          </p>
        </div>
      </div>
    </div>
  );
}
