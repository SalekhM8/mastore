import type { ActionResponse } from "@/contract/app-v1";
import { db } from "@/db/client";
import { canRetryStopped } from "@/db/push-jobs";
import { describeError } from "@/domain/ops/updates";
import { requestPushesOrRun } from "@/jobs/push";
import { asSeller, isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** Retry a stopped update, as the web's Retry: the database function checks membership as the seller. */
export const POST = appRoute<{ jobId: string }>(async (req, ctx, { jobId }) => {
  if (!isId(jobId)) return appError("not_found");
  // Only an update of the workspace open now: its lock was just checked, another workspace's was not.
  const [own] = await db()`select id from public.push_jobs where id = ${jobId} and workspace_id = ${ctx.workspace.id}`;
  if (!own) return appError("invalid", "That update could not be found. Pull down to refresh and try again.");
  if (!(await canRetryStopped(ctx.workspace.id, jobId)))
    return appJson<ActionResponse>({
      notice:
        "That update isn't needed any more: the listing has ended, the product was removed, or the marketplace isn't connected.",
    });
  const { error } = await asSeller(req).rpc("retry_push_job", { p_job_id: jobId });
  if (error) {
    // Only one waiting update per listing and kind: a newer one already carries the latest values.
    if (error.code === "23505")
      return appJson<ActionResponse>({
        notice: "A newer update for this listing is already waiting, so this one is not needed.",
      });
    return appError("invalid", "Mastore could not retry that update. Pull down to refresh and try again.");
  }
  const run = await requestPushesOrRun([jobId]);
  if (run.ran > 0) {
    const [j] = await db()<
      { status: string; last_error: unknown }[]
    >`select status, last_error from public.push_jobs where id = ${jobId}`;
    if (j?.status === "dead")
      return appError(
        "invalid",
        `It stopped again: ${describeError(j.last_error) || "the marketplace turned it down"}.`,
      );
    if (j?.status === "failed")
      return appJson<ActionResponse>({ notice: "The marketplace did not answer. Mastore keeps trying by itself." });
    return appJson<ActionResponse>({ notice: "Sent." });
  }
  return appJson<ActionResponse>({ notice: "Sending it again now. It shows under Recent updates." });
});

export const OPTIONS = appPreflight;
