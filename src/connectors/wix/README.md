# Wix connector

A seller's own website on Wix Stores. It fills the `storefront` channel slot (already in the
database, schedules and limits), so no migration was needed. Shown to sellers as "Wix".

Run against one live Wix site (newer catalogue) since 17 Nov 2026: connect, import, a sale, a
cancellation, a hand edit of stock, a new product and stock updates all passed. The first catalogue
has not been run live. The list under "To prove on a live store" is what is still open.

## How it connects

1. Mastore sends the seller to `https://www.wix.com/app-installer` with our app id and a return
   address that carries our own signed state.
2. The seller picks a site and approves the permissions.
3. Wix returns to `/connect/storefront/callback` with `instanceId` and `signedInstance`. There is no
   code to exchange. The signed copy is checked with the app secret before the id is believed.
4. A four-hour token is minted from the app id, app secret and instance id whenever one is needed.
   Only the instance id is kept; there is no refresh token.

A site that does not sell in GBP, or has no Wix Stores, is refused at connect with a plain reason.

## What a listing is

One variant of one Wix product. The listing id is `productId_variantId` (no colon: the stock ledger keys on it); a V1
product with no variants uses Wix's all-zero variant id. On V3 every product has a real variant,
but an order line for a product without options names none: the connector then fetches the order
and asks Wix for the product's only variant. Mastore keeps one product per variant, so name, description and
photos are only changed on Wix for a product with a single variant. For one variant of several,
only price and stock are sent, so its siblings are never rewritten.

## Two catalogues

Every Wix site is on the first catalogue (V1) or the newer one (V3), never both, and it can move
from V1 to V3. `catalogue.ts` asks which and hands back the same interface either way (`v1.ts`,
`v3.ts`). V3 is remembered for good; V1 is asked again every ten minutes.

| | V1 | V3 |
|---|---|---|
| Stock setting | per product | per variant per location |
| Set stock | `trackQuantity: true` on every call, or Wix stops counting the product | needs the row's `revision`; read again and retry once if stale |
| Locations | none | default location only: it is what the checkout sells from |
| Price | a number, cheap to change | every option and variant sent back whole, with ids |
| Create | product, then stock, then photos | one call |

## Stock rules

- An approved order is the sale. Units come back only as far as Wix restocked them: the seller
  chooses that when cancelling or refunding, and each order line carries the count
  (`restockQuantity`). Cancelled or refunded without restocking, the count stays down everywhere.
- A refund sends no event Mastore listens for; the order poll picks up its restock. Only the first
  restock of a line is followed: a second, later one on the same line is left to the drift check.
- Wix also announces the stock drop an order causes. That is never applied, or the sale would be
  counted twice. On V3 only a change with reason `MANUAL` from an app other than Mastore is
  followed (the seller edited stock in Wix), and the live count is read from Wix. V1 stock events
  carry no reason, so none are applied; the regular drift check covers a hand edit there.
- Orders that Wix copied in from eBay, Amazon, Etsy or TikTok are skipped: Mastore counted them at
  the marketplace. Imported (migrated) orders and lines that are not Wix Stores products are skipped.
- A variant Wix is not counting imports as 1 when in stock, 0 when not. The seller sets the real
  count when checking the import. The first stock update turns counting on in Wix.
- A new product whose stock could not be set is deleted again: an uncounted product sells without limit.

## Setting it up (founder steps)

1. Create a Wix developer account and an app at dev.wix.com (self-hosted, no Wix-hosted code).
2. Permissions to add: Manage Your App; Read Orders; Read v3 catalog (PII); Read Products and
   Manage Products (V1); Product Read, Product Read Admin, Product Write, Inventory Item Read,
   Inventory Item Write, Location Read Limited (V3).
3. Declare Catalog V3 compatibility in the app dashboard, or new sites cannot install it.
4. Webhooks, all to `https://mastorehq.com/api/webhooks/storefront`: Order Approved, Order
   Canceled, App Instance Removed, Product Created/Updated/Deleted and Inventory Item Updated With
   Reason (V3), Product Created/Changed/Deleted and Variants Changed (V1).
5. Release a version (webhook changes only reach sites after a release), then create a share
   install link and take the id from the address it redirects to.
6. Set on Vercel: `WIX_APP_ID`, `WIX_APP_SECRET`, `WIX_WEBHOOK_PUBLIC_KEY`, `WIX_SHARE_URL_ID`.

Until the journeys below have passed, only billing-exempt (founder and test) workspaces see Wix.

## To prove on a live store

- The install return: that `state` comes back and `signedInstance` verifies as documented.
- The token call's answer after the app is removed from a site (assumed: any 4xx means removed).
- That Wix accepts the token without a "Bearer" prefix.
- Webhook body and algorithm (documented by example only): raw JWT, RS256.
- V1: what the other variants' stock becomes when the first update turns counting on for a product.
- V1: whether an order for a product without managed variants names a variant id.
- V3: the error for a stale product revision (handled as 409 or any message naming "revision").
- Photos passed as outside URLs: that Wix copies them rather than hot-linking.
- Rate limits are unpublished; the push lane is set to the storefront default.
