"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useState } from "react";
import { CONSENT_EVENT, readConsent, writeConsent } from "./consent";
import { captureEvent, dropQueued, isPublicPage, loadPostHog, PRIVATE_ATTR } from "./posthog";

/**
 * Meta and TikTok pixels and PostHog analytics, plus the cookie banner that gates them. Nothing
 * loads, and nothing is sent to any of them, until the visitor presses Accept. No personal data is
 * passed to the pixels: events carry a name only. What PostHog may see is set out in ./posthog.
 */

type Fbq = ((...args: unknown[]) => void) & {
  queue?: unknown[];
  loaded?: boolean;
  version?: string;
  callMethod?: (...a: unknown[]) => void;
  push?: unknown;
};
type Ttq = { track: (e: string) => void; page: () => void; load: (id: string) => void } & Record<string, unknown>;

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    ttq?: Ttq;
    TiktokAnalyticsObject?: string;
  }
}

/** Our event names, mapped to each platform's standard events so ad optimisation understands them. */
const EVENTS = {
  signup: { meta: "CompleteRegistration", tiktok: "CompleteRegistration" },
  connected: { meta: "StartTrial", tiktok: "Contact" },
  activated: { meta: "Lead", tiktok: "SubmitForm" },
  plan_chosen: { meta: "Subscribe", tiktok: "Subscribe" },
} as const;
export type TrackedEvent = keyof typeof EVENTS;

let loaded = false;
const pending: TrackedEvent[] = [];

function injectScript(src: string): void {
  const s = document.createElement("script");
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

function loadMeta(id: string): void {
  if (window.fbq) return;
  const fbq: Fbq = (...args: unknown[]) => {
    if (fbq.callMethod) fbq.callMethod(...args);
    else fbq.queue?.push(args);
  };
  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = "2.0";
  fbq.push = fbq;
  window.fbq = fbq;
  window._fbq = fbq;
  injectScript("https://connect.facebook.net/en_US/fbevents.js");
  fbq("init", id);
}

function loadTikTok(id: string): void {
  if (window.ttq) return;
  const queue: unknown[][] = [];
  const stub: Record<string, unknown> = { _i: {}, _t: {}, _o: {} };
  for (const m of [
    "page",
    "track",
    "identify",
    "instances",
    "debug",
    "on",
    "off",
    "once",
    "ready",
    "alias",
    "group",
    "enableCookie",
    "disableCookie",
    "holdConsent",
    "revokeConsent",
    "grantConsent",
  ]) {
    stub[m] = (...args: unknown[]) => queue.push([m, ...args]);
  }
  const ttq = Object.assign(queue, stub) as unknown as Ttq;
  window.TiktokAnalyticsObject = "ttq";
  window.ttq = ttq;
  (ttq as Record<string, unknown>)._i = { [id]: [] };
  (ttq as Record<string, unknown>)._t = { [id]: Date.now() };
  injectScript(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
}

function send(e: TrackedEvent): void {
  window.fbq?.("track", EVENTS[e].meta);
  window.ttq?.track(EVENTS[e].tiktok);
}

/** Records a conversion. Before consent it waits; if the visitor rejects, it is dropped. */
export function track(e: TrackedEvent): void {
  if (readConsent() === "denied") return;
  captureEvent(e);
  if (loaded) send(e);
  else pending.push(e);
}

export function Pixels({
  metaId,
  tiktokId,
  posthog,
}: {
  metaId: string | null;
  tiktokId: string | null;
  posthog: { key: string; host: string } | null;
}) {
  const pathname = usePathname();
  // An add-photos link carries a write token in its path: no tracker may see that URL.
  const private_ = pathname?.startsWith("/add-photos/") ?? false;
  const [consent, setConsent] = useState<ReturnType<typeof readConsent> | "unknown">("unknown");

  useEffect(() => {
    setConsent(readConsent());
    const on = (ev: Event) => setConsent((ev as CustomEvent).detail);
    window.addEventListener(CONSENT_EVENT, on);
    return () => window.removeEventListener(CONSENT_EVENT, on);
  }, []);

  useEffect(() => {
    if (consent === "denied") {
      pending.length = 0;
      dropQueued();
    }
    if (consent !== "granted" || loaded || private_) return;
    if (metaId) loadMeta(metaId);
    if (tiktokId) loadTikTok(tiktokId);
    if (posthog) void loadPostHog(posthog.key, posthog.host);
    loaded = true;
    for (const e of pending.splice(0)) send(e);
  }, [consent, metaId, tiktokId, posthog, private_]);

  // Off the marketing pages, the whole document is marked private before the replay can read the new
  // screen, so text in pop-ups drawn outside the page body is hidden too.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute(PRIVATE_ATTR, !isPublicPage(pathname ?? "/app"));
  }, [pathname]);

  // One page view per route, after consent.
  useEffect(() => {
    if (consent !== "granted" || !pathname || private_) return;
    window.fbq?.("track", "PageView");
    window.ttq?.page();
  }, [consent, pathname, private_]);

  if (private_ || consent !== null || (!metaId && !tiktokId && !posthog)) return null;
  return (
    <div
      role="dialog"
      aria-label="Cookies"
      className="glass fixed right-3 bottom-3 left-3 z-50 rounded-[20px] p-5 sm:right-auto sm:left-6 sm:max-w-md"
    >
      <p className="text-[15px] text-ink">
        We use cookies to see which of our ads bring sellers to Mastore and how the site is used, so we can improve it.
        The ones that keep you signed in are used either way.{" "}
        <a href="/privacy#cookies" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
          Details
        </a>
      </p>
      <div className="mt-4 flex gap-2">
        <button type="button" className="btn btn-primary btn-sm flex-1" onClick={() => writeConsent("granted")}>
          Accept
        </button>
        <button type="button" className="btn btn-secondary btn-sm flex-1" onClick={() => writeConsent("denied")}>
          Reject
        </button>
      </div>
    </div>
  );
}

/** Drop into a page to record a conversion once when it renders. */
export function TrackEvent({ name }: { name: TrackedEvent }) {
  useEffect(() => {
    track(name);
  }, [name]);
  return null;
}
