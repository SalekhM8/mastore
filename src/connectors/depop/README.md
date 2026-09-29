# Depop connector

Depop Selling API (partner API, OAuth 2.0 model for cross-listing tools). Implements `ChannelConnector` from `src/connectors/contract.ts`. One shop per connected seller, keyed by Depop's numeric seller id. Staging (`partnerapi-staging.depop.com`) and production (`partnerapi.depop.com`) have separate credentials; the environment is chosen by config.

## Auth model

OAuth 2.0 authorization code with PKCE (mandatory). `buildAuthorizeUrl` sends the seller to `https://www.depop.com/settings/oauth/apps/?response_type=code&client_id=…&redirect_uri=…&state=…&scope=shop_read+products_read+products_write+orders_read&code_challenge=…&code_challenge_method=S256`. Scopes are joined with `+`. The verifier is `HMAC-SHA256(OAUTH_STATE_SECRET, "depop-pkce:" + state)` so the callback rebuilds it from the state Depop echoes back.

Depop returns `code` (10 minutes, single use) and `state`. Tokens: `POST /api/v1/oauth2/access-token/` as a form with `grant_type`, `code`, `redirect_uri`, `client_id`, `client_secret`, `code_verifier`. Access tokens last one hour; refresh tokens rotate on every refresh (the old pair is invalidated at once) and the grant expires a year after consent. `invalid_grant`, `invalid_refresh_token` and `unauthorized` map to `auth_revoked`. Every call carries `Authorization: Bearer`.

`identify` calls `GET /api/v1/shop/` (`shop_read`) for the seller id, username and country. Webhook order payloads carry `seller_id`, so events route by it.

## Listings

`external_listing_id` is the SKU; `external_ids` holds `sku`, `productId` and `slug`. Depop listings sell one unit per line; `quantity` is the stock of that SKU.

| Journey | Call |
|---|---|
| Publish | `PUT /api/v1/products/by-sku/{sku}/` with address, description, price, `national_shipping_cost`, quantity, pictures (public URLs, up to 8), department, product_type, size, condition, brand_name, attributes. On sale immediately. |
| Stock | On sale: `PATCH …` `{quantity}` (never zero). Zero: `POST …/mark-as-sold/`. Sold or removed and stock returns: `GET …` then `PUT …` with the same details and the new quantity, which is Depop's documented restock path. |
| Price | `PATCH …` `{price_amount}` |
| Edit | Price alone is a PATCH; any other change is a full `PUT` rebuilt from the current listing |
| Remove | `POST …/mark-as-sold/` (keeps the listing visible with a sold overlay; DELETE is permanent and not used). 404 counts as done. |
| Snapshot | `GET …`; quantity is 0 unless `status` is `STATUS_ONSALE`; `STATUS_DELETED*` and banned statuses map to ended |
| Import | `GET /api/v1/products/?state=all&limit=100&sort_by=id_desc&cursor=…` |

Depop needs a `department` (`menswear`, `womenswear`, `kidswear`, `everything-else`) and a `product_type` id from its taxonomy (`https://api.depop.com/api/v3/attributes/`, key `group`), and for sized product types a `size_set_id` and `size_id`. The product's attributes carry `depop_department`, `depop_product_type`, and optionally `depop_size_set_id`, `depop_size_id`, `depop_shipping_gbp`. Depop validates the combination and its message is surfaced to the seller. Condition map: new and new_other → `brand_new`, refurbished and used_like_new → `used_like_new`, used_very_good → `used_excellent`, used_good → `used_good`, used_acceptable and for_parts → `used_fair`. The title becomes the first line of the description, since Depop has no title field.

## Orders

`GET /api/v1/orders/?from=<ISO>&limit=100&cursor=…`. A purchase takes the item off sale on Depop, so every order is a sale on creation (one unit per line, keyed on `purchase_item_id`, price = `sold_price` in pence). `status: CANCELLED` is a cancellation. A refund leaves the listing sold on Depop and is not treated as stock returning; the seller relists by hand if the item comes back. `GET /api/v1/orders/{purchase_id}/` fetches one order. The order carries the buyer's name and address; the schema never reads them.

## Webhooks

Registered by API with the seller's token: `POST /api/v1/webhooks/ {url, enabled, event_types}`; the response includes a `secret` shown once, which goes in `DEPOP_WEBHOOK_SECRET`. Subscribe `https://mastorehq.com/api/webhooks/depop` to `v1:order.*` and `v1:product.update`. Each delivery has `X-Depop-Signature` = hex HMAC-SHA256(secret, `${X-Depop-Timestamp}.${raw body}`); deliveries more than five minutes old are rejected. The envelope is `{id, event_type, created_at, data}`; for order events `data` is the full order and `id` is stable per order across event types, so the receipt id is `id:event_type:created_at`. Order webhooks yield sales and cancellations directly; product webhooks become `listing_changed` with the live quantity and status. Delivery is best effort with no retries, so the ten-minute poll is the safety net.

## Error mapping

Depop returns `{id, errors:[{code, message}]}`. 429 → `rate_limited` (Retry-After honoured, else 5 s). 401, `unauthorized`, `partner_access_denied` → `auth_revoked`. 500, 502, 503, 504 or a thrown fetch → `retryable`. 404 or `product_not_found` → `terminal` `depop.not_found`. Everything else → `terminal` `depop.<code>` with Depop's message (for example `product_has_been_banned`, `invalid_size`, `ingest_picture_error`).

## Rate limits

Per connected seller: 200 create-or-full-update requests per 10 seconds, 6,000 other requests per minute. Per application: 30,000 requests per minute across all sellers. Queue policy in `src/jobs/push.ts`: concurrency 2 per account, 10 calls per second.

## Fixtures

`fixtures/` holds recorded-shape responses used by `tests/contract/depop/depop.test.ts`: token, shop, a product, a products page, an upsert response, an orders page, one order, and `v1:order.new` and `v1:product.update` webhook bodies.
