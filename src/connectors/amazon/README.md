# Amazon connector

amazon.co.uk (`A1F83G8C2ARO7P`), Selling Partner API, Europe region. Implements `ChannelConnector` from `src/connectors/contract.ts`. Sandbox and production differ only by API host; authorisation always happens on real Seller Central.

## Auth model

Login with Amazon (LWA) authorization code. `buildAuthorizeUrl` sends the seller to `sellercentral.amazon.co.uk/apps/authorize/consent?application_id=…&state=…`, plus `version=beta` while the app is Draft in the Solution Provider Portal (`AMAZON_APP_DRAFT`). Amazon ignores any redirect URI in that URL and uses the OAuth Redirect URI registered for the app, `https://mastorehq.com/connect/amazon/callback`.

Amazon calls the redirect URI with `state`, `selling_partner_id` and `spapi_oauth_code`. The callback route accepts `spapi_oauth_code` as the code and hands every query parameter to `exchangeAuthCode`, which keeps `selling_partner_id` in `CredentialBundle.extra.sellerId`. That seller id is the account's `external_account_id`, the path parameter on every Listings call, and the `SellerId` notifications carry, so events route by it.

Amazon can also start the flow (Appstore or Seller Central). It calls `/connect/amazon/start` with `amazon_callback_uri`, `amazon_state` and `selling_partner_id`; the start route signs in the seller, then redirects to that callback with `amazon_state`, our `state`, `redirect_uri` and `version=beta` when draft.

Tokens: `POST https://api.amazon.com/auth/o2/token` with `client_id` and `client_secret` in the form body (no Basic auth). Access tokens last one hour; refresh tokens do not rotate. `invalid_grant`, `invalid_client` and `unauthorized_client` map to `auth_revoked`. Every call carries the access token in `x-amz-access-token`. No AWS SigV4 is needed.

`identify(bundle)` takes the seller id from the OAuth redirect and checks it with one `GET /listings/2021-08-01/items/{sellerId}?marketplaceIds=A1F83G8C2ARO7P&pageSize=1` (Product Listing role). It does not call `/sellers/v1/marketplaceParticipations`: that needs Selling Partner Insights, which the app does not hold, and it failed every connection on 12 Oct 2026. `healthCheck` uses the same listings check.

## Listings (Listings Items API v2021-08-01)

One listing = one seller SKU. `external_listing_id` is the SKU; `external_ids` holds `sku`, `asin` and `productType` (the product type is required on every PATCH).

| Journey | Call | Body |
|---|---|---|
| Publish | `PUT /listings/2021-08-01/items/{sellerId}/{sku}?marketplaceIds=…` | `requirements: LISTING_OFFER_ONLY`, `merchant_suggested_asin`, `condition_type`, `condition_note`, `purchasable_offer` (`our_price[].schedule[].value_with_tax` in GBP), `fulfillment_availability` (`fulfillment_channel_code: DEFAULT`, `quantity`) |
| Stock | `PATCH …` | `replace /attributes/fulfillment_availability` |
| Price | `PATCH …` | `replace /attributes/purchasable_offer` |
| Edit | `PATCH …` | price, `condition_type`, `condition_note`, `item_name`, `product_description`, `main_product_image_locator`, `other_product_image_locator_N` |
| Remove | `DELETE …` | 404 counts as done |
| Snapshot | `GET …?includedData=summaries,offers,fulfillmentAvailability,issues` | quantity from the DEFAULT channel, price from the B2C offer, 404 → ended |
| Import | `GET /listings/2021-08-01/items/{sellerId}?…&pageToken=` | 20 per page, capped by Amazon at 1,000 SKUs |

Every attribute value is an array of objects carrying `marketplace_id`, which is how Amazon's product type schemas are shaped.

Publishing attaches an offer to an existing catalogue item, so it needs an ASIN. Order of preference: `channelHints.amazon.asin`, then `attributes.asin`, then a Catalog Items search (`GET /catalog/2022-04-01/items?identifiers=…&identifiersType=EAN|UPC|ISBN|GTIN`) on the product barcode. With neither, the push is terminal `amazon.needs_asin` and the seller is told to add a barcode or ASIN. Creating brand-new catalogue items (product type schemas, `requirements: LISTING`) is not in v1.

Amazon processes submissions asynchronously. A 200 with `status: ACCEPTED` means queued and is reported as `ok`; `status: INVALID` is terminal with Amazon's own issue messages joined. The six-hourly reconcile and `snapshotListing` read back the live state. Title, description and image edits only take effect if Amazon accepts the seller as a contributor for that catalogue item; otherwise Amazon returns an issue that reaches the seller unchanged.

Condition map: new → `new_new`, new_other → `new_open_box`, refurbished → `refurbished_refurbished`, used grades map one to one, for_parts → `used_acceptable` (Amazon has no lower grade). Amazon.co.uk does not accept used listings in Clothing, Shoes, Baby, Grocery, Pet and Sports; Amazon's rejection message is surfaced as-is.

## Error mapping

429 or error code `QuotaExceeded` → `rate_limited` (Retry-After honoured, else 2 s). 401, or 403 with code `Unauthorized` → `auth_revoked`. 5xx or a thrown fetch → `retryable`. 404 → `terminal` `amazon.not_found`. Other 403 → `terminal` `amazon.forbidden`. Other 4xx → `terminal` with Amazon's `message` and `details`.

## Rate limits (Amazon's published defaults)

- Listings put/patch/delete/get: 5 requests per second per seller.
- `getOrders`: 0.0167 per second (one a minute), burst 20. `getOrderItems`, `getOrder`: 0.5 per second, burst 30.
- Catalog search: 5 per second. Sellers API: one a minute.
- Queue policy in `src/jobs/push.ts`: concurrency 1 per account, 4 calls per second. The order poll runs every two minutes per account.

## Orders

`pullOrders(account, sinceIso, cursor)` calls `GET /orders/v0/orders?MarketplaceIds=…&LastUpdatedAfter=…&MaxResultsPerPage=100` (or `NextToken`) and `GET /orders/v0/orders/{id}/orderItems` per order. Any status other than `Canceled` is a sale, because Amazon holds stock from `Pending` onwards; `Canceled` is a cancellation. `PendingAvailability` is skipped. Unit price = `ItemPrice.Amount / QuantityOrdered` in pence. Lines without a `SellerSKU` cannot be matched to a listing and are skipped. Idempotency is by `OrderItemId`, the same key the notification carries.

Buyer name, address and email sit behind a restricted data token this app never requests, so nothing here can see them.

## Notifications

Amazon delivers notifications to an SQS queue or an EventBridge bus, never to a URL. Real time therefore needs a forwarder in AWS:

1. SQS queue with a policy allowing `sqs:SendMessage` from Amazon's principal (`arn:aws:iam::437568002678:root`).
2. `POST /notifications/v1/destinations` with a grantless token (`client_credentials`, scope `sellingpartnerapi::notifications`) pointing at the queue ARN.
3. Per connected seller, `POST /notifications/v1/subscriptions/ORDER_CHANGE` with the seller's token, `payloadVersion: "1.0"` and the destination id.
4. A Lambda on the queue posts each message body unchanged to `https://mastorehq.com/api/webhooks/amazon` with `x-mastore-signature: hex(hmac_sha256(AMAZON_FORWARD_SECRET, body))`.

`verifyWebhook` checks that HMAC (constant time), accepts the raw notification, an SQS envelope (`Body`) or an EventBridge envelope (`detail`), returns `topic: ORDER_CHANGE`, `externalAccountId` = `SellerId`, and `externalOrderId` = `AmazonOrderId`. The ingest job then calls `pullOrder` for that order, because ORDER_CHANGE carries quantities but no prices. Cancellations need no price and `parseInbound` emits them directly.

Live since 20 Oct 2026: queue `mastore-amazon-notifications` (eu-west-2, AWS account 362346190515), forwarder Lambda `mastore-amazon-forwarder` (see `infra/amazon-forwarder/`), destination `AMAZON_NOTIFICATION_DESTINATION_ID`. `subscribeSellerEvents` subscribes each seller to `ORDER_CHANGE` on import (filter: `OrderStatusChange` and `BuyerRequestedChange`; Amazon rejects a marketplace filter here). The two-minute poll stays as the safety net. Stock the seller changes in Seller Central is read every five minutes (paced at four reads a second, inside Amazon's five), price and title on the half hour. Not built yet, and the only way to real time: the forwarder above, subscribed to `ORDER_CHANGE` and `LISTINGS_ITEM_MFN_QUANTITY_CHANGE`.

## Fixtures

`fixtures/` holds recorded-shape responses used by `tests/contract/amazon/amazon.test.ts`: LWA token, marketplace participations, listing submission (accepted and invalid), a listing item, a listing search page, a catalogue search, orders with items, and ORDER_CHANGE notifications for a new order and a cancellation.

## Returns

Seller-fulfilled returns exist only as a report: `GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE` (Reports API 2021-06-30, role Inventory and Order Tracking). The order poll requests one at most every 4 hours (45-day window) and collects it on a later poll; the pending id lives in `account_settings.returns_report`. Rows are matched by column name; `Order ID` and `Order Item ID` are the ids the sale was recorded under. Rejected and cancelled requests are skipped. A cancelled report means no returns. The download link is pre-signed: no token is sent to it. So an Amazon return reaches the Returns inbox within about 4 hours, not seconds. Not yet seen against a live return (13 Oct 2026).
