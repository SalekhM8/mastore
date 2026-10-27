"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { settleCancelRequest } from "@/db/sales";
import { requireWorkspace } from "@/lib/workspace";

const Form = z.object({ line: z.string().min(1).max(200), back: z.enum(["/app", "/app/sales"]) });

/** "I've dealt with it" on a buyer's cancel request: its banner goes. Stock is not changed. */
export async function settleCancel(formData: FormData): Promise<void> {
  const { workspace, userId, email } = await requireWorkspace();
  const parsed = Form.safeParse({ line: formData.get("line"), back: formData.get("back") });
  const to = parsed.success ? parsed.data.back : "/app";
  if (!parsed.success)
    redirect(`${to}?error=${encodeURIComponent("That order could not be found. Refresh and try again.")}`);
  const done = await settleCancelRequest(workspace.id, parsed.data.line, { userId, email });
  revalidatePath("/app");
  revalidatePath("/app/sales");
  redirect(
    `${to}?notice=${encodeURIComponent(done ? "Marked as dealt with. If the marketplace confirms the cancellation, Mastore still puts the stock back." : "That request is already dealt with.")}`,
  );
}
