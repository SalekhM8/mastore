import { z } from "zod";

/** Every Depop response is parsed with one of these before anything is read from it. */

export const TokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.string().optional(),
});

export const OAuthError = z.object({
  code: z.number().int().optional(),
  error: z.string(),
  message: z.string().optional(),
  detail: z.string().optional(),
});

export const ErrorBody = z.object({
  id: z.string().optional(),
  errors: z.array(z.object({ code: z.string(), message: z.string() })).optional(),
  error: z.string().optional(),
  message: z.string().optional(),
});

export const SellerDetails = z.object({
  id: z.number().int(),
  username: z.string(),
  country_code: z.string(),
});

export const Picture = z.object({ url: z.string(), height: z.number().optional(), width: z.number().optional() });

export const PRODUCT_STATUSES = [
  "STATUS_ONSALE",
  "STATUS_PURCHASED",
  "STATUS_MARKED_AS_SOLD",
  "STATUS_DELETED",
  "STATUS_DELETED_ONSALE",
  "STATUS_DELETED_PURCHASED",
  "STATUS_DELETED_MARKED_AS_SOLD",
  "STATUS_USER_BANNED_ONSALE",
  "STATUS_USER_BANNED_PURCHASED",
  "STATUS_PRODUCT_BANNED_ONSALE",
  "STATUS_PRODUCT_BANNED_PURCHASED",
] as const;

/** The full product, as returned by GET and needed again for a PUT when restocking. */
export const Product = z.object({
  sku: z.string().nullable().optional(),
  product_id: z.number().int(),
  slug: z.string(),
  status: z.string(),
  address: z.object({ country_code: z.string(), state: z.string().optional() }),
  description: z.string(),
  price_currency: z.string(),
  price_amount: z.string(),
  current_price: z.string().optional(),
  discount_price: z.string().optional(),
  auto_send_offer_price: z.string().optional(),
  auto_negotiate_offer_price: z.string().optional(),
  international_shipping_cost: z.string().optional(),
  national_shipping_cost: z.string().optional(),
  depop_shipping: z.unknown().optional(),
  quantity: z.number(),
  pictures: z.array(Picture).default([]),
  department: z.string(),
  product_type: z.string(),
  size_set_id: z.number().optional(),
  size_id: z.number().optional(),
  condition: z.string().optional(),
  colour: z.array(z.string()).default([]),
  style: z.array(z.string()).default([]),
  age: z.array(z.string()).default([]),
  source: z.array(z.string()).default([]),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  is_boosted: z.boolean().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const ProductsPage = z.object({
  meta: z.object({ cursor: z.string().optional(), has_more: z.boolean().optional() }).optional(),
  data: z.array(Product).default([]),
});

export const UpsertResponse = z.object({
  product_id: z.number().int(),
  slug: z.string(),
  sku: z.string().nullable().optional(),
});

export const LineItem = z.object({
  purchase_item_id: z.number().int(),
  sku: z.string().nullable().optional(),
  product_id: z.number().int(),
  slug: z.string().optional(),
  parcel_id: z.string().optional(),
  original_price: z.string().optional(),
  sold_price: z.string().optional(),
  sold_via_offers: z.boolean().optional(),
});

/** Only the fields we use. The order carries the buyer's name and address; they are never parsed. */
export const Order = z.object({
  seller_id: z.number().int().optional(),
  purchase_id: z.string(),
  status: z.string(),
  currency: z.string().optional(),
  line_items: z.array(LineItem).default([]),
  refund_summary: z
    .object({
      buyer_refund_amount: z.string().optional(),
      refund_date: z.string().optional(),
      refunded_by: z.string().optional(),
    })
    .optional()
    .nullable(),
  created_at: z.string(),
});

export const OrdersPage = z.object({
  meta: z.object({ cursor: z.string().optional(), has_more: z.boolean().optional() }).optional(),
  data: z.array(Order).default([]),
});

export const WebhookEnvelope = z.object({
  id: z.string(),
  event_type: z.string(),
  created_at: z.string(),
  data: z.unknown(),
});
