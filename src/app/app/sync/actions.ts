"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { dismissIncident } from "@/db/ops";
import { canRetryStopped } from "@/db/push-jobs";
import { requestPushesOrRun } from "@/jobs/push";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";

const JobForm = z.object({ jobId: z.string().uuid() });
const IncidentForm = z.object({ incidentId: z.string().uuid() });

function back(kind: "notice" | "error", message: string): never {
  redirect(`/app/sync?${kind}=${encodeURIComponent(message)}#attention`);
}

function messageOf(e: unknown): string | null {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string")
    return (e as { message: string }).message;
  return null;
}

/** One-click retry of a stopped update. The RPC checks membership; then we nudge the queue. */
const NO_LONGER_NEEDED =
  "That update isn't needed any more: the listing has ended, the product was removed, or the marketplace isn't connected.";

export async function retryJob(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = JobForm.safeParse({ jobId: formData.get("jobId") });
  if (!parsed.success) back("error", "That update could not be found. Refresh the page and try again.");
  const supabase = await supabaseServer();
  // Only an update of the workspace open now: its lock was just checked, another workspace's was not.
  const { data: own } = await supabase
    .from("push_jobs")
    .select("id")
    .eq("id", parsed.data.jobId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (!own) back("error", "That update could not be found. Refresh the page and try again.");
  if (!(await canRetryStopped(workspace.id, parsed.data.jobId))) back("notice", NO_LONGER_NEEDED);
  const { error } = await supabase.rpc("retry_push_job", { p_job_id: parsed.data.jobId });
  if (error) {
    // Only one waiting update per listing and kind: a newer one already carries the latest values.
    if (error.code === "23505")
      back("notice", "A newer update for this listing is already waiting, so this one is not needed.");
    back("error", "Mastore could not retry that update. Refresh the page and try again.");
  }
  const run = await requestPushesOrRun([parsed.data.jobId]);
  revalidatePath("/app/sync");
  revalidatePath("/app");
  if (run.ran > 0) {
    // Ran here and then (no job runner): say how it went.
    const { data } = await supabase.from("push_jobs").select("status, last_error").eq("id", parsed.data.jobId).single();
    if (data?.status === "dead")
      back("error", `It stopped again: ${messageOf(data.last_error) ?? "the marketplace turned it down"}.`);
    if (data?.status === "failed") back("notice", "The marketplace did not answer. Mastore keeps trying by itself.");
    back("notice", "Sent.");
  }
  back("notice", "Sending it again now. It shows under Recent updates.");
}

/** The seller has dealt with a problem. */
export async function dismissProblem(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = IncidentForm.safeParse({ incidentId: formData.get("incidentId") });
  if (!parsed.success) back("error", "That problem could not be found. Refresh the page and try again.");
  await dismissIncident(workspace.id, parsed.data.incidentId);
  revalidatePath("/app/sync");
  revalidatePath("/app");
  redirect("/app/sync#problems");
}
