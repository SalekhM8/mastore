# Shopify connector

A seller's own Shopify store. It is its own channel, `shopify` (migration
`20261118120000_shopify_woocommerce_channels.sql`), not another platform in Wix's `storefront`
slot: push limits, poll schedules and the kill switch are all keyed by channel, and a seller may run
more than one kind of website. Shown to sellers as "Shopify".

Not yet run against a live store. Everything here is built from Shopify's reference pages and the
contract tests in `tests/contract/shopify`. The list under "To prove on a live store" is what the
docs left open.

## How it connects

1. "Connect Shopify" asks for the store's address (`/connect/shopify/shop`). Anything a seller is
   likely to paste is accepted (the bare name, the admin address); only the `name.myshopify.com`
   form is kept, and a custom domain is refused with a plain reason.
2. Mastore sends the seller to `https://<store>/admin/oauth/authorize` with our client id, scopes,
   state and `/connect/shopify/callback` as the return address. The store is bound into the state.
3. Shopify returns with `code`, `shop`, `state` and an HMAC of the whole query. The HMAC and the
   exact store domain are checked before the code is exchanged.
4. The code becomes an expiring offline token (`expiring=1`, one hour) and a refresh token (90 days,
   replaced on every refresh). An install that did not grant every permission Mastore needs is
   refused, as is a store with no stock location or one that does not sell in GBP.
5. The store's primary location is chosen at connect and kept with the credentials. It is the one
   location Mastore reads and writes stock at.

## What a listing is

One variant of one Shopify product. The listing id is `productId_variantId`, both numeric (no
colon: the stock ledger keys on it). Name and description belong to the product, so they are only
changed on Shopify for a product with a single variant; for one variant of several only price and
stock are sent, so its siblings are never rewritten.

A new listing is one product with one variant, tracked and stocked at Mastore's location, then
published to the Online Store (a product made through the API is on no sales channel until it is).
Shopify does not insist SKUs are unique, so the SKU is looked up first: a product Mastore made in the
last fifteen minutes with the same title is reused (a retry after a lost answer); any other is a
clash for the seller to settle.

Delisting sets stock to zero and archives a single-variant product. A variant of several only loses
its stock.

## Stock rules

- The sale is the order's creation. Shopify takes stock off "available" when an order is placed,
  paid or not, so that is when the other marketplaces must lose it too.
- Units come back only where the seller restocked them: a refund line with restock type `cancel`,
  `return` or `legacy_restock` gives them back at once, since Shopify has already put them back on
  sale (holding a restocked return for the seller in Mastore counted it twice: the drift check
  followed Shopify, then "put back on sale" added it again). A refund without restocking changes
  nothing, on Shopify or in Mastore.
- Stock is set with `inventorySetQuantities`, naming the quantity it expects to replace
  (`changeFromQuantity`) under an idempotency key. If a sale landed in between, it reads again and
  retries once.
- An untracked variant sells without limit, so it imports as 1. The drift check never reads an untracked count (it is not one), so a sale of it is not undone as a seller's edit back to 1. The first stock update turns
  tracking on, and stocks the item at the location if it was not.
- Shopify's stock webhooks are not subscribed: a sale raises one too, and would be counted twice.
  `products/update` is followed for title, price and status only. The regular drift check covers a
  hand edit to stock in Shopify.
- Orders that Shopify's marketplace tools copied in (Marketplace Connect, the Amazon and TikTok
  channels) are skipped: Mastore counted them at the marketplace. An order whose `source_name` is
  another app's id is fetched through the API, which says which channel it came from.
- Gift cards and custom lines are not stock.
- Webhook ids past 2^53 are kept whole: `parseJson` reads any bare integer of 16 digits or more as a
  string, and leaves text inside strings alone.

## Privacy

Orders are read for stock only. No customer field is queried, and the webhook body's customer and
address fields are never read. Shopify still requires protected customer data approval (level 1) for
any public app that reads orders.

The three mandatory privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`)
are set in the app's configuration, not per store. Unsigned deliveries get a 401 before anything is
stored (Shopify's review checks this). A customer request has nothing to act on, and its receipt is
deleted at once. A store's redaction, sent 48 hours after uninstall, is recorded like an eBay account
deletion.

## Setting it up (founder steps)

1. Create a Shopify Partners account and a public app in the Dev Dashboard (not a custom app:
   custom apps only install on one store).
2. App URL `https://mastorehq.com/app/channels` (where a seller lands from Shopify admin); allowed redirection URL
   `https://mastorehq.com/connect/shopify/callback`.
3. Use the expiring offline tokens the Dev Dashboard issues by default. Do not opt into
   non-expiring tokens.
4. Scopes (in the app's configuration as well as the request): `read_products`, `write_products`,
   `read_inventory`, `write_inventory`, `read_locations`, `read_orders`, `read_publications`,
   `write_publications`.
5. Request protected customer data access, level 1 only (order access, no customer fields). Give the
   reason "stock sync: order lines only, no buyer details stored".
6. Compliance webhooks, all three to `https://mastorehq.com/api/webhooks/shopify`.
7. Set on Vercel: `SHOPIFY_API_KEY` (client id) and `SHOPIFY_API_SECRET` (client secret). The same
   secret signs the install callback and every webhook.
8. Apply migration `20261118120000_shopify_woocommerce_channels.sql` (human review first).
9. Install on a development store, run the journeys below, then submit for App Store review if
   sellers are to find it there. Until then, stores install it from Mastore's own link.

Only billing-exempt (founder and test) workspaces see Shopify until the Mastore app has public distribution: the journeys passed on a dev store on 19 Nov 2026.

## To prove on a live store

- The install callback's HMAC as documented, and that `state` comes back unchanged.
- That the token answer lists granted scopes as we parse them (comma separated, write implies read).
- A refresh: that the new refresh token replaces the old one and the old one stops working.
- `inventorySetQuantities` with `changeFromQuantity` on API 2026-10: the stale error code
  (`CHANGE_FROM_QUANTITY_STALE`) and that the idempotency key is accepted.
- `productSet` with `inventoryQuantities` on a new product: stock lands at the location in one call.
- Photos passed as outside URLs: that Shopify copies them in and the product is not held back while
  it does.
- `publishablePublish` with only `write_publications`: that the product appears on the Online Store.
- Webhook ids past 2^53 in a real delivery (assumed from Shopify's samples).
- `X-Shopify-Event-Id` present on every topic we subscribe to, and the same across retries.
- A Marketplace Connect order: its `source_name` and `channelInformation` as we match them.
- A cancellation with and without "restock items", and a refund with return: restock types as read.
- `refunds/create` for a cancellation: whether Shopify also raises it (we count each refund line once
  by its line id either way).
- A frozen store (unpaid bill): 402 as documented.
- Rate limits: the cost-based bucket on a Basic plan with a large catalogue import.
