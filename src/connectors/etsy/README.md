# Etsy connector

Etsy Open API v3. Implements `ChannelConnector` from `src/connectors/contract.ts`. One shop per connected account; the shop id is the account key. There is no sandbox: development runs against a real shop with test listings.

## Auth model

OAuth 2.0 authorization code with PKCE. `buildAuthorizeUrl` sends the seller to `www.etsy.com/oauth/connect` with `client_id` (the keystring), `redirect_uri`, `scope`, `state`, `code_challenge` and `code_challenge_method=S256`. The code verifier is `HMAC-SHA256(OAUTH_STATE_SECRET, "etsy-pkce:" + state)` so the callback can rebuild it from the state Etsy echoes back; nothing is stored between the two requests. The callback route passes every query parameter to `exchangeAuthCode`, which needs `state`.

Tokens: `POST https://api.etsy.com/v3/public/oauth/token` with `client_id` in the form body and no secret. Access tokens last one hour; refresh tokens last 90 days and rotate on every refresh, so the new one always replaces the old. The access token is `<user_id>.<token>`; the prefix is kept in `extra.userId`. Every request carries `x-api-key: keystring:shared_secret` and `Authorization: Bearer`.

Scopes: `shops_r shops_w listings_r listings_w listings_d transactions_r`. `shops_w` lets Mastore make the processing profile (readiness state) Etsy now requires on physical listings; shops connected before 20 Oct 2026 lack it and are told to make one on Etsy.

`identify` calls `GET /users/me` for the shop id, then `GET /shops/{shop_id}` for the name. Webhooks carry `shop_id`, so events route to the account by it.

## Listings

`external_listing_id` is the Etsy listing id; `external_ids` holds `listingId` and `sku`.

| Journey | Calls |
|---|---|
| Publish | `POST /shops/{shop}/listings` (form: quantity, title, description, price, who_made, when_made, taxonomy_id, shipping_profile_id, return_policy_id, is_supply, type=physical, tags) → `PUT /listings/{id}/inventory` to set the SKU and quantity → `POST …/images` per photo (bytes fetched from the URL, multipart, `rank`, `overwrite`) → `PATCH …` `state=active` |
| Stock | `GET` then `PUT /listings/{id}/inventory`: every live offering rewritten with the new quantity, SKU and price kept. Quantity 0 deactivates instead. If Etsy shows the listing `sold_out` or `inactive` and stock returns, it is set `active`. |
| Price | Same inventory rewrite with the new price as a decimal |
| Edit | `PATCH …` for title, description, tags; inventory rewrite for price; photo re-upload |
| Remove | `PATCH … state=inactive`. Deleting is permanent on Etsy; deactivating keeps photos and stats. 404 counts as done. |
| Snapshot | `GET /listings/{id}?includes=Images,Inventory`; `inactive`, `expired`, `removed` and 404 → ended |
| Import | `GET /shops/{shop}/listings?limit=100&offset=…&includes=Images,Inventory`, `removed` skipped, `sold_out` imported as active with quantity 0 |

Etsy only allows handmade, vintage (20 years or older) or craft supply items. The product's attributes carry `etsy_taxonomy_id` (required), and optionally `etsy_when_made`, `etsy_who_made`, `etsy_is_supply`. Defaults: `who_made=someone_else`, `when_made=before_2007` for used items and `2020_2026` for new, `is_supply=false`. Etsy validates category and era itself and its message is surfaced to the seller. A listing needs the shop's delivery profile; the first non-deleted one is used, and a shop without one gets a plain message to create one.

## Error mapping

429 → `rate_limited` (Retry-After honoured, else 5 s). 401 → `auth_revoked`. 5xx or a thrown fetch → `retryable`. 404 → `terminal` `etsy.not_found`. 403 → `terminal` `etsy.forbidden`. Other 4xx → `terminal` with Etsy's `error` string.

## Rate limits

Per API key: 10 requests per second and 10,000 per rolling day for a personal app; commercial apps get more, shown in the developer portal. Headers `x-remaining-this-second` and `x-remaining-today` report usage. Queue policy in `src/jobs/push.ts`: app-wide, concurrency 2, 8 calls per second. The order poll runs every 30 minutes because webhooks carry sales.

## Orders

`pullOrders` calls `GET /shops/{shop}/receipts?min_last_modified=<epoch>&limit=100&offset=…&sort_on=updated`. A paid receipt is a sale (Etsy holds stock at payment); `status: canceled` is a cancellation. Lines are keyed on `transaction_id` and matched to listings by `listing_id`. Unit price is the transaction price in pence. The receipt payload carries buyer name, address and email; the schema does not read them and nothing stores them.

## Webhooks

Subscriptions are created in Etsy's webhook portal (Manage your apps → Go to Webhook portal → Add Endpoint), not by API. Subscribe `https://mastorehq.com/api/webhooks/etsy` to `order.paid` and `order.canceled`; `order.shipped` and `order.delivered` do not move stock. The portal shows a signing secret `whsec_…` that goes in `ETSY_WEBHOOK_SECRET`.

Each delivery has headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. Signature = base64(HMAC-SHA256(base64decode(secret without `whsec_`), `${id}.${timestamp}.${body}`)); the header may hold several space-separated entries, each optionally prefixed `v1,`. Deliveries older or newer than five minutes are rejected. Etsy retries on failure with backoff for up to about 27 hours, reusing the same `webhook-id`, which the ingress uses to dedupe.

The payload is `{event_type, resource_url, shop_id}`. `verifyWebhook` returns `externalAccountId` = shop id and `externalOrderId` = the receipt id from `resource_url`; the ingest job then calls `pullOrder` to fetch the receipt, so the ledger sees the same transaction ids the poll produces.

## Fixtures

`fixtures/` holds recorded-shape responses used by `tests/contract/etsy/etsy.test.ts`: token, `/users/me`, shop, a listing with inventory and images, a created draft, inventory, a listings page, delivery profiles, return policies, receipts, one receipt and an `order.paid` webhook body.
