# TikTok Shop connector

TikTok Shop Open API (Partner Center app, UK market). Implements `ChannelConnector` from `src/connectors/contract.ts`. One shop per connected account, keyed by TikTok's shop id. TikTok's docs are login-gated and JavaScript-rendered; the wire format here was taken from the official SDK models and cross-checked against two community SDKs.

## Auth model

The seller opens `https://services.tiktokshop.com/open/authorize?service_id={service id}&state=…` (or the legacy `auth.tiktok-shops.com/oauth/authorize?app_key=…`), approves the app, and is sent to the app's registered redirect URL (`https://mastorehq.com/connect/tiktok/callback`) with `code` and `state`.

The token server is a different host from the API: `GET https://auth.tiktok-shops.com/api/v2/token/get?app_key&app_secret&auth_code&grant_type=authorized_code`, and `…/token/refresh?…&refresh_token&grant_type=refresh_token`. Success is `code: 0` in the body, not the HTTP status. The response gives `access_token`, `access_token_expire_in` and `refresh_token_expire_in` as epoch seconds (about 7 days and a year), `open_id`, `seller_name` and `seller_base_region`. Refresh tokens rotate.

Straight after the code exchange, `GET /authorization/202309/shops` lists the shops the token covers, each with `id`, `name`, `region` and `cipher`. The UK shop (`region: GB`) is chosen, and its id, name, region and cipher are kept in the credential bundle's `extra`, because every shop-level call needs the cipher and nothing else can retrieve it later. `identify` reads those fields.

## Request signing

Every API call to `https://open-api.tiktokglobalshop.com` carries query parameters `app_key`, `timestamp` (seconds) and, for shop-level endpoints, `shop_cipher`, plus `sign`; the access token goes in the `x-tts-access-token` header. `sign` = lowercase hex HMAC-SHA256 with the app secret as key over `app_secret + path + <sorted query as key+value, excluding sign and access_token, skipping empty values> + body + app_secret`. The body is included unless the request is multipart. `shop_cipher` must be omitted on `/authorization/*`, `/seller/*`, `/product/*/images/upload`, `/product/*/files/upload`, `/product/*/compliance/*`, `/product/*/global_products/*` and `POST /product/*/brands`; the connector strips it there.

Responses are `{code, message, request_id, data}`. `code !== 0` is a failure regardless of HTTP status.

## Listings

`external_listing_id` is the product id; `external_ids` holds `productId`, `skuId`, `warehouseId` and `sellerSku`. Stock is keyed (SKU, warehouse); the shop's default sales warehouse is used.

| Journey | Call |
|---|---|
| Publish | `POST /product/202309/images/upload` (multipart `data`, `use_case=MAIN_IMAGE`) per photo → `GET /logistics/202309/warehouses` → `POST /product/202309/products` with `save_mode=LISTING`, title, description, `category_id`, `main_images[{uri}]`, one SKU with `seller_sku`, `price{amount,currency}` and `inventory[{warehouse_id,quantity}]`, `package_weight`, `is_pre_owned` |
| Stock | `POST /product/202309/products/{id}/inventory/update` `{skus:[{id, inventory:[{warehouse_id, quantity}]}]}`. Stock returning to a `SELLER_DEACTIVATED` product reactivates it. |
| Price | `POST /product/202309/products/{id}/prices/update` `{skus:[{id, price:{amount, currency}}]}` |
| Edit | `POST /product/202309/products/{id}/partial_edit` for title, description and images; price via the price endpoint |
| Remove | `POST /product/202309/products/deactivate` `{product_ids}`. Deleting destroys order history on TikTok, so it is never called. |
| Snapshot | `GET /product/202309/products/{id}`; quantity is the sum over warehouses when `status` is `ACTIVATE`, else 0; `DELETED`, `PLATFORM_DEACTIVATED`, `SELLER_DEACTIVATED` and `FREEZE` map to ended |
| Import | `POST /product/202309/products/search?page_size=100&page_token=…` |

A product needs a leaf category id (`tiktok_category_id` on the product), and every submission goes through TikTok's audit: a 200 means accepted for review. `PRODUCT_STATUS_CHANGE` webhooks and the six-hourly reconcile read back the result.

Review states: `PENDING` shows as "Waiting for TikTok Shop" and `FAILED` as "Rejected by TikTok" with `audit_failed_reasons` (reasons and suggestions) in the seller's words. A new publish starts as processing and the two-minute review check reads the decision back; a listing imported while in review carries its state from the first import. Stock on `PENDING` and `FAILED` products is the seller's inventory, since TikTok still holds it.

## Orders

`POST /order/202309/orders/search?page_size=100&sort_field=update_time&sort_order=ASC&page_token=…` with body `{update_time_ge}`. TikTok commits stock when an order is placed, so every status except `CANCELLED` is a sale, including `UNPAID`; `CANCELLED`, or a line whose `display_status` is `CANCELLED`, is a cancellation. A line item is one unit, keyed by its own id. Unit price is `sale_price` in pence. `GET /order/202309/orders?ids=…` fetches one order for the webhook path. The order payload carries a recipient address and buyer email; the schema never reads them.

## Webhooks

Subscriptions are configured in Partner Center (Manage Webhook) to `https://mastorehq.com/api/webhooks/tiktok`, or by `PUT /event/202309/webhooks {event_type, address}`. The `Authorization` header is the lowercase hex HMAC-SHA256 of `app_key + raw body` with the app secret, no scheme prefix. The body is `{type, tts_notification_id, shop_id, timestamp, data}`; the numeric `type` is not reliably documented, so the topic comes from the data shape: `order_id` → order event (with `cancel_status` → cancellation, `return_status` → return), `product_id` → product event. Order events name the order and the ingest job fetches it; product events become `listing_changed` so the snapshot path reads the live state; a product event for an id Mastore has not seen (a product the seller made in Seller Center, announced by the type 5 status event when it is submitted) imports that one product through `getRemoteListing`, so it appears within seconds. Drafts are left out until submitted. The hourly discovery sweep is the safety net. `tts_notification_id` dedupes retries. There is no timestamp in the signature, so replay protection is by that id alone.

## Error mapping

HTTP 429 → `rate_limited` (Retry-After honoured, else 3 s). HTTP 401, or a message mentioning token, authorisation or expiry, or HTTP 403 → `auth_revoked`. 5xx or a thrown fetch → `retryable`. A message saying not found → `terminal` `tiktok.not_found`. Any other non-zero code → `terminal` with TikTok's message.

## Rate limits

TikTok computes quota per app from the number of authorised shops and does not publish fixed numbers or expose a quota endpoint; the connector reacts to 429. Queue policy in `src/jobs/push.ts`: concurrency 1 per account, 1 call per second. The order poll runs every five minutes because webhooks carry sales.

## Fixtures

`fixtures/` holds recorded-shape responses used by `tests/contract/tiktok/tiktok.test.ts`: token, shops, warehouses, image upload, created product, product detail, product search, an empty success, orders search, orders by id, order and product webhooks, and a token error.

## Returns

`POST /return_refund/202309/returns/search` (scope Return & Refund Basic). A `RETURN_AND_REFUND` request becomes one `return` per returned line, keyed by `order_id` and `order_line_item_id`, the ids the sale was recorded under; refund-only and replacement requests and cancelled or rejected requests are skipped. `pullReturns` runs with the order poll (45-day lookback); `pullOrder` also looks up returns on the order, so the return webhook reaches the Returns inbox in seconds. Field names from TikTok's published 202309 SDK models; not yet seen against a live shop (13 Oct 2026).
