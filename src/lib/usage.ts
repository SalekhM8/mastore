import { after } from "next/server";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";

/**
 * What sellers do in Mastore, counted on our own server so it covers every seller, with or without
 * analytics cookies: nothing is stored on or read from their device. One line per action goes to
 * PostHog after the response has been sent, so the seller never waits for it and a failure here
 * never fails their action. No personal data: an event carries its name, the account and workspace
 * ids, and a few plain facts (a marketplace name, a count, a yes or no). Never a title, a name, an
 * email or anything a buyer wrote.
 */

export type UsageEvent =
  | "workspace_created"
  | "marketplace_connected"
  | "marketplace_disconnected"
  | "marketplace_settings_saved"
  | "sync_switched"
  | "import_requested"
  | "imported_listings_confirmed"
  | "product_created"
  | "product_updated"
  | "stock_set"
  | "product_published"
  | "product_removed"
  | "product_restored"
  | "listing_ended"
  | "listing_retried"
  | "return_decided"
  | "card_added"
  | "subscription_changed"
  | "payment_failed"
  | "marketplace_answered";

/** Which door the seller came through: the website, the phone app, or Claude/ChatGPT. */
export type Via = "web" | "app" | "assistant";
export interface Who {
  readonly workspaceId: string;
  readonly userId?: string;
  readonly via?: Via;
}

type Facts = Readonly<Record<string, string | number | boolean | null>>;

async function send(who: Who, event: UsageEvent, facts: Facts): Promise<void> {
  const key = env().NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return;
  try {
    await fetch(`${env().NEXT_PUBLIC_POSTHOG_HOST}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        event,
        // The same id the browser uses once a seller is signed in, so both land on one timeline.
        distinct_id: who.userId ?? `workspace:${who.workspaceId}`,
        timestamp: new Date().toISOString(),
        properties: { ...facts, workspace_id: who.workspaceId, via: who.via ?? "web", recorded_by: "server" },
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (e) {
    logger.debug({ err: e, event }, "usage event not sent");
  }
}

/** Counts one seller action. Returns at once; the sending happens after the response. */
export function recordUsage(who: Who, event: UsageEvent, facts: Facts = {}): void {
  // Counting must never be the reason a seller's action fails, whatever goes wrong in here.
  try {
    if (env().NODE_ENV === "test") return;
    try {
      after(() => send(who, event, facts));
    } catch {
      // Outside a request (a background job): send without holding anything up.
      void send(who, event, facts);
    }
  } catch (e) {
    logger.debug({ err: e, event }, "usage event not recorded");
  }
}

/**
 * Runs one seller action and counts how it ended: `ok` true with the facts of the result, or `ok`
 * false with the kind of error (never its message, which can quote a product). The action's own
 * result or error passes through untouched.
 */
export async function counted<R>(
  who: Who,
  event: UsageEvent,
  run: () => Promise<R>,
  factsOf: (r: R) => Facts = () => ({}),
): Promise<R> {
  let r: R;
  try {
    r = await run();
  } catch (e) {
    // "OperationError" is a refusal the seller can fix; anything else is our fault.
    recordUsage(who, event, { ok: false, error_kind: e instanceof Error ? e.constructor.name : "unknown" });
    throw e;
  }
  recordUsage(who, event, { ...factsOf(r), ok: true });
  return r;
}
