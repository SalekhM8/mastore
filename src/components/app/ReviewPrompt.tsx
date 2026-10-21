import Link from "next/link";
import { IconArrowRight } from "@/components/ui/icons";
import { waitingCount } from "@/lib/operations/review";

/** Shown wherever a seller lands while imported listings wait for the quick check. */
export async function ReviewPrompt({ workspaceId }: { workspaceId: string }) {
  const n = await waitingCount(workspaceId);
  if (n === 0) return null;
  return (
    <Link
      href="/app/catalogue/review"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-field)] bg-orange-100 px-4 py-3 text-[15px] text-ink transition-colors hover:bg-orange-200"
    >
      <span>
        <span className="font-semibold">
          {n} imported listing{n === 1 ? " is" : "s are"} waiting for a quick check
        </span>{" "}
        before Mastore keeps {n === 1 ? "it" : "them"} in sync.
      </span>
      <span className="inline-flex items-center gap-1 font-semibold text-orange-600">
        Check imported listings <IconArrowRight size={16} />
      </span>
    </Link>
  );
}
