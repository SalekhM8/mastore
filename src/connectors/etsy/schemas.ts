import { z } from "zod";

/** Every Etsy response is parsed with one of these before anything is read from it. */

export const TokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1),
  scope: z.string().optional(),
});

export const OAuthError = z.object({ error: z.string(), error_description: z.string().optional() });

export const ErrorBody = z.object({ error: z.string().optional() });

export const Money = z.object({ amount: z.number(), divisor: z.number(), currency_code: z.string().optional() });

export const Self = z.object({ user_id: z.number().int(), shop_id: z.number().int() });

export const Shop = z.object({
  shop_id: z.number().int(),
  shop_name: z.string(),
  currency_code: z.string().optional(),
  user_id: z.number().int().optional(),
});

export const Offering = z.object({
  offering_id: z.number().int().optional(),
  quantity: z.number().int(),
  is_enabled: z.boolean().optional(),
  is_deleted: z.boolean().optional(),
  price: Money.optional(),
  /** Etsy refuses an inventory write that leaves it off any offering ("All offerings need readiness state"). */
  readiness_state_id: z.number().int().optional().nullable(),
});

export const InventoryProduct = z.object({
  product_id: z.number().int().optional(),
  sku: z.string().optional().nullable(),
  is_deleted: z.boolean().optional(),
  offerings: z.array(Offering).default([]),
  property_values: z.array(z.unknown()).default([]),
});

export const Inventory = z.object({
  products: z.array(InventoryProduct).default([]),
  price_on_property: z.array(z.number()).default([]),
  quantity_on_property: z.array(z.number()).default([]),
  sku_on_property: z.array(z.number()).default([]),
});

export const ListingImage = z.object({
  listing_image_id: z.number().int(),
  rank: z.number().int().optional(),
  url_fullxfull: z.string().optional(),
  url_570xN: z.string().optional(),
});

export const LISTING_STATES = ["active", "inactive", "sold_out", "draft", "removed", "expired"] as const;

export const Listing = z.object({
  listing_id: z.number().int(),
  shop_id: z.number().int().optional(),
  title: z.string(),
  description: z.string().optional(),
  state: z.enum(LISTING_STATES),
  quantity: z.number().int(),
  price: Money.optional(),
  url: z.string().optional(),
  updated_timestamp: z.number().int().optional(),
  images: z.array(ListingImage).optional().nullable(),
  /** The listing's SKUs, on the listing itself now Etsy no longer includes the inventory on reads. */
  skus: z.array(z.string()).optional(),
  inventory: Inventory.optional().nullable(),
});

export const Listings = z.object({ count: z.number().int(), results: z.array(Listing).default([]) });

export const ShippingProfiles = z.object({
  count: z.number().int().optional(),
  results: z
    .array(
      z.object({
        shipping_profile_id: z.number().int(),
        title: z.string().optional(),
        is_deleted: z.boolean().optional(),
      }),
    )
    .default([]),
});

export const ReturnPolicies = z.object({
  count: z.number().int().optional(),
  results: z.array(z.object({ return_policy_id: z.number().int() })).default([]),
});

export const Transaction = z.object({
  transaction_id: z.number().int(),
  listing_id: z.number().int(),
  sku: z.string().optional().nullable(),
  quantity: z.number().int(),
  price: Money.optional(),
  paid_timestamp: z.number().int().optional().nullable(),
  created_timestamp: z.number().int().optional(),
});

/** Only the fields we use. Buyer name, address and email are in the payload and deliberately not parsed. */
export const Receipt = z.object({
  receipt_id: z.number().int(),
  status: z.string(),
  is_shipped: z.boolean().optional(),
  is_paid: z.boolean().optional(),
  created_timestamp: z.number().int(),
  updated_timestamp: z.number().int().optional(),
  transactions: z.array(Transaction).default([]),
});

export const Receipts = z.object({ count: z.number().int(), results: z.array(Receipt).default([]) });

/** Webhook payload: event name, a URL to fetch the resource, and the shop. */
export const WebhookPayload = z.object({
  event_type: z.string(),
  resource_url: z.string().optional(),
  shop_id: z.union([z.number().int(), z.string()]),
});
