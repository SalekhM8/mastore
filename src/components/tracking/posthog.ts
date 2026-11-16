import type { CaptureResult, PostHog } from "posthog-js";
import { shareableUrl } from "@/domain/attribution";

/**
 * Product analytics and session replay (PostHog). Loaded only after the visitor accepts cookies.
 * What leaves the site is kept free of personal data: addresses lose every query parameter except
 * campaign tags, typed input is never recorded, and inside the app and on the sign-in pages all
 * on-screen text is masked in replays and dropped from click events, so a buyer's name or a
 * seller's email is never sent. A signed-in seller is known by their account id only.
 */

/** Marks a part of the page whose text must never reach analytics. */
export const PRIVATE_ATTR = "data-ph-private";

let client: PostHog | null = null;
let loading = false;
let identity: { id: string; workspaceId: string | null } | null = null;
const queued: string[] = [];

function scrub(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  const path = window.location.pathname;
  // An add-photos link carries a write token in its path.
  if (path.startsWith("/add-photos/")) return null;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag) continue;
    for (const [k, v] of Object.entries(bag)) {
      if (typeof v === "string" && /^https?:\/\//.test(v) && v.includes("?")) bag[k] = shareableUrl(v);
    }
  }
  if (!isPublicPage(path) && event.properties) {
    // What a clicked element says can be a buyer's name or a seller's email. PostHog carries that
    // text in three places; all three are emptied, leaving which kind of element was clicked.
    delete event.properties.$el_text;
    const chain = event.properties.$elements_chain;
    if (typeof chain === "string") {
      event.properties.$elements_chain = chain.replace(/text="(?:[^"\\]|\\.)*"/g, 'text=""');
    }
    const els = event.properties.$elements;
    if (Array.isArray(els)) {
      for (const el of els) {
        delete el.$el_text;
        delete el.text;
      }
    }
  }
  return event;
}

/** Marketing pages hold nothing personal; everything else might. */
export function isPublicPage(path: string): boolean {
  return !/^\/(app|login|signup|forgot|reset|invite|connect|auth)(\/|$)/.test(path);
}

export async function loadPostHog(key: string, host: string): Promise<void> {
  if (client || loading) return;
  loading = true;
  const { default: posthog } = await import("posthog-js");
  posthog.init(key, {
    api_host: host,
    defaults: "2025-05-24",
    capture_pageview: "history_change",
    person_profiles: "identified_only",
    before_send: scrub,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: `[${PRIVATE_ATTR}], [${PRIVATE_ATTR}] *`,
    },
  });
  client = posthog;
  if (identity) apply(identity);
  for (const name of queued.splice(0)) posthog.capture(name);
}

function apply(who: { id: string; workspaceId: string | null }): void {
  client?.identify(who.id, who.workspaceId ? { workspace_id: who.workspaceId } : undefined);
}

/** Ties this browser's visits to a signed-in seller, by account id only. Waits for consent. */
export function identifySeller(id: string, workspaceId: string | null): void {
  identity = { id, workspaceId };
  apply(identity);
}

/** Records a named moment (sign-up, activation, plan chosen). Waits for consent. */
export function captureEvent(name: string): void {
  if (client) client.capture(name);
  else queued.push(name);
}

/** Forgets everything queued: the visitor rejected cookies. */
export function dropQueued(): void {
  queued.length = 0;
  identity = null;
}
