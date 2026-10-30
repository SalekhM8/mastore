import { channelName } from "@/components/ui";
import { IconAlert } from "@/components/ui/icons";
import { pendingCancelRequests } from "@/db/sales";
import { settleCancel } from "./cancel-actions";

/**
 * Orders the buyer asked to cancel that the marketplace has not confirmed yet. Shown on every plan:
 * posting one of these costs the seller the item and the postage.
 */
export async function CancelRequests({
  workspaceId,
  back = "/app",
}: {
  workspaceId: string;
  /** The page to come back to after "I've dealt with it". */
  back?: "/app" | "/app/sales";
}) {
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
              <li key={`${p.channel}-${p.line}`} className="flex flex-wrap items-center gap-x-3">
                <span>
                  {channelName(p.channel)} order {p.orderId}
                  {p.title ? ` · ${p.title}` : ""}
                  {p.channel === "amazon"
                    ? ". Cancel it in Amazon Seller Central (Orders > Manage orders > Cancel order)."
                    : `. Cancel it on ${channelName(p.channel)}.`}
                </span>
                <form action={settleCancel}>
                  <input type="hidden" name="line" value={p.line} />
                  <input type="hidden" name="back" value={back} />
                  <button type="submit" className="font-semibold text-ink underline underline-offset-4">
                    I've dealt with it
                  </button>
                </form>
              </li>
            ))}
          </ul>
          <p className="mt-1 t-small text-ink-3">
            The marketplace does not cancel it for you. Once it confirms the cancellation, Mastore puts the stock back
            and this goes away. If the marketplace turned the request down, or you've handled it another way, press I've
            dealt with it.
          </p>
        </div>
      </div>
    </div>
  );
}
