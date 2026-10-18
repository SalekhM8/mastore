"use server";

import { redirect } from "next/navigation";
import { recordFeedback } from "@/db/lifecycle";
import { env } from "@/lib/env";
import { ANSWERS, readFeedback } from "@/lib/feedback-token";
import { currentUser } from "@/lib/supabase/server";

/**
 * Records a one-click answer from an email. It runs as a form post from the page, never on the
 * GET itself, so a mail scanner that opens every link cannot answer for the seller.
 */
export async function saveAnswer(formData: FormData): Promise<void> {
  const token = String(formData.get("t") ?? "");
  const answer = String(formData.get("a") ?? "");
  const claims = readFeedback(env().OAUTH_STATE_SECRET, token);
  if (!claims || !ANSWERS[claims.q].includes(answer)) redirect("/feedback?invalid=1");
  await recordFeedback({
    workspaceId: claims.w,
    question: claims.q,
    askedAt: claims.at,
    answer,
    userId: (await currentUser())?.id ?? null,
  });
  redirect(`/feedback?t=${encodeURIComponent(token)}&a=${answer}&saved=1`);
}
