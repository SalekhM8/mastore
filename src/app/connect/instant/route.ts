import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import type { EbayConnector } from "@/connectors/ebay";
import { getChannelAccount } from "@/db/channel-accounts";
import { getConnector } from "@/jobs/connectors";
import { EBAY_SESSION_COOKIE } from "@/lib/ebay-instant";
import { withContext } from "@/lib/log";
import { requireWorkspace } from "@/lib/workspace";

function fail(message: string): never {
  redirect(`/app/channels?error=${encodeURIComponent(message)}`);
}

/**
 * Turns on instant eBay updates for one connected account. eBay only delivers sale and listing
 * notifications to apps it has whitelisted when they are registered with OAuth tokens, so the seller
 * approves one more, long-lived eBay token. The session id travels in an HttpOnly cookie and eBay
 * sends the seller back to the normal eBay callback, which finishes the job.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const { workspace } = await requireWorkspace();
  const accountId = request.nextUrl.searchParams.get("account") ?? "";
  const row = /^[0-9a-f-]{36}$/.test(accountId) ? await getChannelAccount(accountId) : null;
  if (!row || row.workspace_id !== workspace.id || row.channel !== "ebay") fail("eBay account not found.");
  const connector = getConnector("ebay") as EbayConnector | null;
  if (!connector) fail("eBay is not configured.");
  const started = await connector.startNotificationConsent();
  if (started.kind !== "ok") {
    withContext({ workspaceId: workspace.id, channel: "ebay", channelAccountId: row.id }).warn(
      { result: started.kind },
      "could not start eBay instant-updates consent",
    );
    fail("eBay could not start the approval for instant updates. Try again in a minute.");
  }
  const headers = new Headers({ Location: started.value.url.toString() });
  headers.append(
    "Set-Cookie",
    `${EBAY_SESSION_COOKIE}=${encodeURIComponent(`${row.id}.${started.value.sessionId}`)}; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=900`,
  );
  return new Response(null, { status: 302, headers });
}
