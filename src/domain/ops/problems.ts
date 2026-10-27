/**
 * What each kind of problem means to a seller: a plain title, what happened, and the one thing to do
 * next. Pure, so the wording is tested without a page.
 */

export interface ProblemInput {
  kind: string;
  details: Record<string, unknown>;
  /** The marketplace's display name, e.g. "eBay". */
  marketplace: string | null;
  /** Where Reconnect starts for this marketplace, e.g. "/connect/ebay/start". */
  reconnectHref: string | null;
  /** The marketplace account it is about, for the Disconnect way out. */
  accountId?: string | null;
  productId: string | null;
  productTitle: string | null;
  listingTitle: string | null;
  orderId: string | null;
  isOwner: boolean;
  /** For a member: who to ask, e.g. "the workspace owner, sam@shop.co.uk," (theOwner). */
  owner?: string;
}

export interface ProblemView {
  title: string;
  body: string;
  action: { label: string; href: string } | null;
  /** A second way to close it, e.g. disconnecting a marketplace the seller no longer sells on. */
  alternative: { label: string; href: string } | null;
  /** A note in place of an action, e.g. for a member who cannot reconnect. */
  note: string | null;
  /** Whether the seller can dismiss it. Problems that close themselves once fixed cannot. */
  dismissible: boolean;
  /** How many times it has happened, when more than once. */
  repeats: number;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function errorMessage(v: unknown): string | null {
  if (v && typeof v === "object" && "message" in v) return str((v as { message: unknown }).message);
  return null;
}

export function describeProblem(p: ProblemInput): ProblemView {
  const where = p.marketplace ?? "A marketplace";
  const on = p.marketplace ?? "the marketplace";
  const item = p.productTitle ?? p.listingTitle;
  const count = Number(p.details.count ?? 1);
  const repeats = Number.isFinite(count) && count > 1 ? count : 0;
  const productLink = p.productId ? { label: "Open the product", href: `/app/catalogue/${p.productId}` } : null;

  switch (p.kind) {
    case "auth_revoked":
      return {
        title: `${where} needs reconnecting`,
        body: `${where} no longer accepts Mastore's sign-in, so stock changes are not reaching it and its new orders are not being read. Reconnect it and the updates that could not be sent go out straight after. No longer sell on ${on}? Disconnect it instead: your listings there stay as they are, Mastore stops updating them, and this closes.`,
        action: p.isOwner && p.reconnectHref ? { label: `Reconnect ${on}`, href: p.reconnectHref } : null,
        alternative:
          p.isOwner && p.accountId
            ? { label: `Disconnect ${on}`, href: `/app/channels/${p.accountId}/disconnect` }
            : null,
        note: p.isOwner
          ? null
          : `Ask ${p.owner ?? "the workspace owner"} to reconnect it, or to disconnect it if you no longer sell there.`,
        dismissible: false,
        repeats,
      };
    case "push_dead": {
      const reason = errorMessage(p.details.error);
      return {
        title: `An update to ${item ?? "a listing"} on ${on} stopped`,
        body: `${reason ? `${on} said: "${reason}" ` : ""}Fix what it asks for on the product, then press Retry under Stopped updates. This closes by itself once an update to this listing goes through.`,
        action: productLink,
        alternative: null,
        note: null,
        dismissible: true,
        repeats,
      };
    }
    case "drift": {
      const drifted = Number(p.details.drifted ?? 0);
      const checked = Number(p.details.checked ?? 0);
      const examples = Array.isArray(p.details.examples)
        ? (p.details.examples as { title?: unknown; shows?: unknown; should?: unknown }[])
            .slice(0, 5)
            .map(
              (e) =>
                `${String(e.title ?? "listing")} (${on} shows ${String(e.shows)}, Mastore says ${String(e.should)})`,
            )
        : [];
      return {
        title: `${where} shows different stock on ${drifted} of ${checked} listings`,
        body: `So many at once can mean Mastore's own counts are wrong, so Mastore has not changed them on ${on}.${examples.length ? ` For example: ${examples.join("; ")}.` : ""} Compare the counts, correct any that are wrong on the product in Mastore, and this closes once they agree.`,
        action: { label: "Go to products", href: "/app/catalogue" },
        alternative: null,
        note: null,
        dismissible: true,
        repeats: 0,
      };
    }
    case "unmatched_sale": {
      const listingTitle = str(p.details.listing_title);
      const listingId = str(p.details.external_listing_id);
      const order = str(p.details.external_order_id);
      const what = listingTitle ? `"${listingTitle}"` : listingId ? `listing ${listingId}` : "a listing";
      return {
        title: `A sale on ${on} is not linked to a product`,
        body: `${order ? `Order ${order}` : "An order"} sold ${what}, which is not linked to a product in Mastore, so stock on your other marketplaces was not changed. If you sell it elsewhere, lower its stock there by hand. To stop it happening again, import ${on} again from Marketplaces and link it in the import check: this closes once it is linked. If the listing has ended, there is nothing to link: dismiss this once stock is right.`,
        action: { label: "Check imported listings", href: "/app/catalogue/review" },
        alternative: null,
        note: null,
        dismissible: true,
        repeats,
      };
    }
    case "oversell":
      return {
        title: `${item ?? "An item"} sold after it had sold out`,
        body: `${p.orderId ? `Order ${p.orderId}` : "An order"} on ${on} came in when there were none left. Mastore has set it to 0 everywhere so it cannot sell again. If you cannot send it, message the buyer, then cancel and refund the order on ${on}. Dismiss this once you have dealt with it.`,
        action: productLink,
        alternative: null,
        note: null,
        dismissible: true,
        repeats: 0,
      };
    case "webhook_signature_failed":
      return {
        title: `A message from ${on} could not be checked`,
        body: `Mastore ignored it, because it could not prove it came from ${on}. Nothing is lost: Mastore also reads your orders from ${on} directly every few minutes. If this keeps happening, reply to any Mastore email and we will look into it.`,
        action: null,
        alternative: null,
        note: null,
        dismissible: true,
        repeats,
      };
    default:
      return {
        title: "Something needs a look",
        body: "Mastore noticed something it could not handle by itself. Reply to any Mastore email or write to hello@mastorehq.com and we will look into it with you. Dismiss this once it is sorted.",
        action: null,
        alternative: null,
        note: null,
        dismissible: true,
        repeats,
      };
  }
}

/** Where Reconnect starts for a marketplace. OnBuy signs in with keys on its own page. */
export function reconnectHref(channel: string): string {
  return channel === "onbuy" ? "/connect/onbuy" : `/connect/${channel}/start`;
}
