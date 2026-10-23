import Link from "next/link";
import { ukDateTime } from "@/lib/time";

export interface ActivityRow {
  id: string;
  level: string;
  message: string;
  created_at: string;
  /** The product the line is about, when there is one: the line links to it. */
  productId: string | null;
  /** Who did it, with a team. */
  by: string | null;
}

/** The activity feed, shared by the dashboard and the full activity page. */
export function ActivityList({ rows }: { rows: readonly ActivityRow[] }) {
  return (
    <div className="card">
      <ul className="divide-y divide-line text-[15px]">
        {rows.map((a) => {
          const tone = a.level === "error" ? "text-bad-ink" : a.level === "warn" ? "text-warn-ink" : "text-ink";
          return (
            <li key={a.id} className="flex flex-col gap-1 px-5 py-3.5 sm:flex-row sm:gap-4">
              <span className="tnum w-32 shrink-0 t-small text-ink-3 sm:pt-px">{ukDateTime(a.created_at)}</span>
              <span className={tone}>
                {a.productId ? (
                  <Link href={`/app/catalogue/${a.productId}`} className="underline-offset-4 hover:underline">
                    {a.message}
                  </Link>
                ) : (
                  a.message
                )}
                {a.by ? <span className="t-small text-ink-3"> · by {a.by}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Supabase select for activity rows with their product. */
export const ACTIVITY_SELECT =
  "id, level, message, created_at, context, skus(product_id, deleted_at, products(deleted_at))";

/** Turns a selected row into what the list shows. */
export function toActivityRow(
  r: { id: string; level: string; message: string; created_at: string; context: unknown; skus: unknown },
  emailOf: ReadonlyMap<string, string>,
): ActivityRow {
  const id = (r.context as { actor_user_id?: unknown } | null)?.actor_user_id;
  const email = typeof id === "string" ? emailOf.get(id) : undefined;
  const sku = (Array.isArray(r.skus) ? r.skus[0] : r.skus) as
    | { product_id?: string; deleted_at?: string | null; products?: { deleted_at?: string | null } | null }
    | null
    | undefined;
  // A removed product has no page to open, so its lines don't link.
  const live = sku && !sku.deleted_at && !sku.products?.deleted_at;
  return {
    id: r.id,
    level: r.level,
    message: r.message,
    created_at: r.created_at,
    productId: live ? (sku.product_id ?? null) : null,
    by: email && !r.message.includes(email) ? email : null,
  };
}
