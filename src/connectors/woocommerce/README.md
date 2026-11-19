# WooCommerce connector

A seller's own WordPress shop running WooCommerce. It is its own channel, `woocommerce` (migration
`20261118120000_shopify_woocommerce_channels.sql`), for the same reasons as Shopify: limits,
schedules and the kill switch are keyed by channel. Shown to sellers as "WooCommerce".

Not yet run against a live store. Everything here is built from the WooCommerce REST API v3
reference and the contract tests in `tests/contract/woocommerce`. Self-hosted sites vary far more
than any marketplace, so the list under "To prove on a live store" matters more here than anywhere.

## How it connects

There is no Mastore app to register: every store is the seller's own site.

1. "Connect WooCommerce" asks for the shop's address (`/connect/woocommerce/shop`). Only a public
   HTTPS address is accepted: no http, bare IP, port, credentials or private name. WordPress can live
   in a folder, so a path is kept.
2. Mastore sends the seller to `<store>/wc-auth/v1/authorize` (read and write). Our signed state
   rides in `user_id` and in the return address.
3. When the seller approves, their site POSTs a new REST key pair to
   `/api/connect/woocommerce/keys`, server to server. Only a state Mastore signed, for WooCommerce and
   for a store, within its ten minutes, is accepted. The pair is parked encrypted under a token
   derived from the state's nonce, which only the browser that started the connection holds.
4. The site sends the seller back to `/connect/woocommerce/callback`, which completes the connection
   with the full state check, claims the parked keys and checks them: read-only keys are refused, the
   store's address is settled on the one WordPress calls itself (www or not, only ever the same host),
   and a store that does not sell in GBP is refused.

The key pair does not expire. A seller revoking it in WooCommerce shows as the sign-in being lost.

## Calling a self-hosted site

- The host is resolved before every call (cached ten minutes) and refused if any address is private,
  loopback or link-local: the address was typed by a seller, and Mastore's servers must not be aimed
  inside a network.
- Redirects are never followed. A site that moved is reported to the seller.
- The key pair goes in a Basic Authorization header. Some hosts strip it ("Consumer key is
  missing"); the pair is then sent as query parameters, as WooCommerce's docs allow, and that is
  remembered for the store.
- A site without pretty permalinks has no `/wp-json/`; `?rest_route=` is tried and remembered.
- A security or caching plugin answering with an HTML page is a retry, not a failure.

## What a listing is

One simple product (`productId_0`) or one variation of a variable product (`productId_variationId`).
Grouped and external products hold no stock and are skipped. Name and description belong to the
product, so they are only changed for a simple product; a variation gets price and stock only.

A new listing is a published simple product with managed stock. The SKU is looked up first: one made
in the last fifteen minutes with the same name is Mastore's own (a retry after a lost answer); any
other is a clash for the seller. WooCommerce fetches the photos while it answers, so this call waits
up to a minute.

Delisting sets stock to zero and moves a simple product to draft. Nothing is deleted.

## Stock rules

- WooCommerce takes stock when an order reaches `processing`, `on-hold` or `completed`, so those are
  the sale. `cancelled` gives the units back. `pending` and `failed` never took stock and give
  nothing.
- The webhook body is the whole order, so nothing is fetched afterwards. One order raises
  `order.created` and then `order.updated` many times; each line is counted once by its line id.
- Refunds are not read: the restock choice is not in the order, and WooCommerce puts restocked units
  straight back. The regular drift check sees that (after this store's orders are pulled, so it is
  never mistaken for a sale).
- Setting stock turns "Manage stock" on. WooCommerce has no "only if it is still N" write, so a sale
  landing in the same moment can be overwritten briefly; its order then reaches Mastore and the
  corrected count follows. If the site answers with a different count than was sent, a stock plugin
  is managing it and the seller is told.
- An unmanaged product imports as 1 (0 when marked out of stock). The drift check never reads an untracked count (it is not one), so a sale of it is not undone as a seller's edit back to 1. A variation left to its product's
  count ("parent") imports with that count, and the first update gives it its own.
- `product.updated` is followed for title, price and status only, not stock: a sale raises it too.
- Orders copied in from marketplaces (Codisto, or `created_via` naming eBay, Amazon, Etsy or TikTok)
  are skipped.
- Orders carry the buyer's billing and shipping details. Nothing reads them.

## Webhooks

Mastore creates `order.created`, `order.updated` and `product.updated` on the store when it
connects, pointed at `https://mastorehq.com/api/webhooks/woocommerce`, and deletes only its own when
the seller disconnects. Each store's secret is an HMAC of its address under Mastore's signing key, so
nothing per store is stored to check a delivery. WooCommerce disables a webhook after five failed
deliveries in a row; reconnecting turns it back on, and the order poll is the backstop.

The signing key is `OAUTH_STATE_SECRET`. Rotating it breaks every WooCommerce store's webhooks
until each is reconnected (the poll keeps stock right meanwhile).

## Setting it up (founder steps)

1. Nothing to register with WooCommerce.
2. Apply migration `20261118120000_shopify_woocommerce_channels.sql` (human review first).
3. Stand up a test shop on real public hosting with HTTPS (a cheap managed WordPress host is the
   realistic case), WooCommerce installed, currency GBP, a few simple and variable products.
4. Connect it from a founder workspace and run the journeys below.

Open to every seller since 19 Nov 2026, after these journeys passed on a live store (InstaWP).

## To prove on a live store

- The key POST: its exact body, that `user_id` comes back as sent, and that it arrives before the
  seller's browser does (if not, the callback must wait or retry).
- That the return address keeps our `state` and adds `success=1`.
- The site index (`/wp-json/`) giving `home`, on a site behind a caching or security plugin.
- A host that strips Authorization (common on shared Apache hosting): the query-parameter fallback.
- A site without pretty permalinks: `?rest_route=`.
- Webhook headers as we read them: `X-WC-Webhook-Source` (with its trailing slash),
  `X-WC-Webhook-Delivery-Id` stable across retries, and the signature over the raw body.
- Whether WordPress delivers webhooks asynchronously (Action Scheduler): how long after an order they
  arrive on a low-traffic site with WP-Cron.
- `global_unique_id` for the barcode: needs WooCommerce 9.2 or later; older sites ignore it.
- `modified_after` with `dates_are_gmt`: needs WooCommerce 5.8 or later.
- A variable product's variation stock set to "parent", then updated by Mastore.
- A stock plugin (multi-warehouse) keeping its own count: that we see it in the PUT's answer.
- Rate limits: none by default; some hosts throttle or block bursts (watch for 429 and 503 on a
  large import).
