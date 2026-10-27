/**
 * The phone app's push notifications (docs/mobile-app.md section 2): what kinds there are, which
 * come through quiet hours, and what each says. Pure: the sender (src/lib/push/notify.ts) and the
 * app's settings screen use these.
 */

export const NOTIFICATION_KINDS = [
  "sale",
  "oversell",
  "cancel_request",
  "disconnected",
  "update_stopped",
  "return",
  "listing_live",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** In the seller's words, for the settings screen. */
export const NOTIFICATION_LABEL: Record<NotificationKind, { title: string; hint: string }> = {
  sale: { title: "Sales", hint: "Each sale on any marketplace, with what's left." },
  oversell: { title: "Sold the same item twice", hint: "Comes through quiet hours." },
  cancel_request: { title: "Buyer asked to cancel", hint: "So you don't post it." },
  disconnected: { title: "Marketplace disconnected", hint: "Comes through quiet hours." },
  update_stopped: { title: "Update stopped", hint: "A change a marketplace refused." },
  return: { title: "Return to decide", hint: "Put it back on sale or not." },
  listing_live: { title: "Listing live", hint: "When Amazon or TikTok Shop opens a new listing to buyers." },
};

/** These come through quiet hours: they need the seller now. */
export const THROUGH_QUIET: ReadonlySet<NotificationKind> = new Set(["oversell", "disconnected"]);

/** Whether an hour (0 to 23, UK) falls in quiet hours from `start` to `end`, which may run past midnight. */
export function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** The UK hour now, 0 to 23. */
export function ukHour(now: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/London" }).format(now),
  );
}

export interface Notification {
  kind: NotificationKind;
  title: string;
  body: string;
  /** Where tapping it opens in the app. */
  url: string;
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const notification = {
  sale(i: {
    marketplace: string;
    quantity: number;
    title: string;
    left: number;
    productId: string | null;
  }): Notification {
    return {
      kind: "sale",
      title: `${i.marketplace}: ${i.quantity} sold`,
      body: `${clip(i.title)}. ${i.left} left.`,
      url: i.productId ? `/product/${i.productId}` : "/orders",
    };
  },
  oversell(i: { marketplace: string; title: string }): Notification {
    return {
      kind: "oversell",
      title: "Sold the same item twice",
      body: `${clip(i.title)} sold on ${i.marketplace} after it had sold out. Open it to see what to do.`,
      url: "/updates",
    };
  },
  cancelRequest(i: { marketplace: string; orderId: string; title: string | null }): Notification {
    return {
      kind: "cancel_request",
      title: "Buyer asked to cancel: don't post it",
      body: `${i.marketplace} order ${i.orderId}${i.title ? ` · ${clip(i.title, 40)}` : ""}. Cancel it on ${i.marketplace}.`,
      url: "/orders",
    };
  },
  disconnected(i: { marketplace: string }): Notification {
    return {
      kind: "disconnected",
      title: `${i.marketplace} needs reconnecting`,
      body: `Stock changes aren't reaching ${i.marketplace} until it is reconnected, on Marketplaces.`,
      url: "/marketplaces",
    };
  },
  updateStopped(i: { marketplace: string; title: string }): Notification {
    return {
      kind: "update_stopped",
      title: `An update to ${i.marketplace} stopped`,
      body: `${clip(i.title)}: ${i.marketplace} refused the change. See what it said.`,
      url: "/updates",
    };
  },
  returned(i: { marketplace: string; title: string }): Notification {
    return {
      kind: "return",
      title: "A return to decide",
      body: `${clip(i.title)} from ${i.marketplace}. Put it back on sale or not.`,
      url: "/returns",
    };
  },
  listingLive(i: { marketplace: string; title: string; productId: string }): Notification {
    return {
      kind: "listing_live",
      title: `Live on ${i.marketplace}`,
      body: `${clip(i.title)} is open to buyers.`,
      url: `/product/${i.productId}`,
    };
  },
};
