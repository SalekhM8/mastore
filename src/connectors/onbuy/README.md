# OnBuy connector

OnBuy is a UK-only marketplace with a shared catalogue: sellers make offers ("listings") against
catalogue products identified by an OnBuy Product Code (OPC). Every request needs `site_id=2000`.

## Access
- No app-level OAuth. Each seller enables API access in the Seller Control Panel (Settings →
  API) and pastes the **consumer key**, **secret key** and **seller id** into Mastore. They live in
  the encrypted credential bundle under `extra.consumerKey`, `extra.secretKey`, `extra.sellerId`.
- `POST /v2/auth/request-token` (form `consumer_key`, `secret_key`) returns a token that lasts
  15 minutes **and is bound to the IP that requested it**. Vercel functions have no fixed address,
  so the token is never stored: each process requests one and caches it in memory for 10 minutes.
- `Authorization: <token>` raw, no scheme. `Provider-Token` is added when Mastore holds one.
- Optional `ONBUY_PROVIDER_TOKEN` env for the partner token OnBuy issues to listed integrations.

## Listings
- Read: `GET /v2/listings?site_id=2000&filter[sku]=…` (single) or paged `limit/offset`.
- Stock and price: `PUT /v2/listings/by-sku {site_id, listings:[{sku, stock, price}]}`. A
  per-SKU error inside a 200 becomes a terminal result.
- Create: find the OPC (`hints.opc`, else `GET /v2/products?filter[field]=product_code&filter[query]=<barcode>`),
  then `POST /v2/products/{opc}/listings {site_id, listings:{<condition>:{sku, price, stock, handling_time}}}`.
  Products without a barcode or OPC cannot be listed; OnBuy owns titles, descriptions and photos.
- Delist: stock to 0. `DELETE /v2/listings/by-sku` is permanent and is not used.
- Update: only price is the seller's to change.

## Orders
- Poll only. `GET /v2/orders?site_id=2000&filter[status]=all&filter[modified_since]=YYYY-MM-DD HH:MM:SS&sort[modified]=asc&limit&offset`.
- Every status except cancelled/refunded is a sale; those two are cancellations that return units.
- Line id is `${order_id}:${onbuy_internal_reference}`. Buyer fields are never parsed.
- `GET /v2/orders/{id}?site_id=2000` backs `pullOrder`.
- No webhooks exist. `verifyWebhook` always returns invalid.

## Limits
- Hourly and daily quotas answer 429; `Retry-After` is honoured when present, else 60 s.
