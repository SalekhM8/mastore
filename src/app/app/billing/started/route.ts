import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { applyFromSubscription } from "@/jobs/billing";
import { withContext } from "@/lib/log";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { stripe } from "@/lib/stripe";
import { requireOwner } from "@/lib/workspace";

/**
 * Where Stripe Checkout returns a card-first seller who has just added their card. Reads the new
 * subscription from Stripe now, rather than waiting for the webhook, so the seller goes straight on
 * to their marketplaces (or a waiting app-store install) instead of back to the card step.
 * Only a completed checkout for this seller's own workspace counts.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const { workspace } = await requireOwner({ gate: false });
  const id = request.nextUrl.searchParams.get("session_id");
  const client = stripe();
  let applied = false;
  if (id && client) {
    try {
      const session = await client.checkout.sessions.retrieve(id, { expand: ["subscription"] });
      const owner = session.metadata?.workspace_id ?? session.client_reference_id;
      const sub = session.subscription;
      if (owner === workspace.id && session.status === "complete" && sub && typeof sub !== "string") {
        applied = (await applyFromSubscription(sub, new Date())) === workspace.id;
      }
    } catch (e) {
      withContext({ workspaceId: workspace.id, channel: "stripe" }).warn({ err: e }, "checkout session read failed");
    }
  }
  // Stripe has the card but it could not be read back yet: the webhook lands within seconds.
  if (!applied) {
    redirect(
      `/app/billing?notice=${encodeURIComponent("Your card is in. Give it a few seconds, then refresh this page.")}`,
    );
  }
  // The sign-up was counted on the card step; from here it is the start of the trial.
  if ((await cookies()).get(PENDING_CONNECT_COOKIE)?.value) redirect("/connect/confirm");
  redirect("/app/channels?started=1");
}
