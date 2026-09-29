import { z } from "zod";

/** Every OnBuy response is parsed with one of these before anything is read from it. */

export const TokenResponse = z.object({ access_token: z.string().min(1), expires_at: z.number().optional() });

export const ErrorBody = z.object({
  error: z
    .object({ message: z.string().optional(), errorCode: z.union([z.string(), z.number()]).optional() })
    .optional(),
  message: z.string().optional(),
  error_message: z.string().optional(),
});

const Meta = z.object({
  limit: z.coerce.number().optional(),
  offset: z.coerce.number().optional(),
  total_rows: z.coerce.number().optional(),
});

export const Seller = z.object({
  data: z.object({
    seller_id: z.union([z.string(), z.number()]),
    site_id: z.union([z.string(), z.number()]).optional(),
    seller_name: z.string().optional(),
    company_name: z.string().optional(),
  }),
});

export const Listing = z.object({
  name: z.string().optional(),
  sku: z.string(),
  price: z.union([z.string(), z.number()]).optional(),
  stock: z.coerce.number().optional(),
  product_listing_id: z.union([z.string(), z.number()]).optional(),
  product_listing_condition_id: z.union([z.string(), z.number()]).optional(),
  condition: z.string().optional(),
  opc: z.string().optional(),
  product_encoded_id: z.string().optional(),
  product_url: z.string().optional(),
  image_url: z.string().optional(),
  product_codes: z.array(z.string()).optional(),
  updated_at: z.string().optional(),
});

export const ListingsPage = z.object({ results: z.array(Listing).default([]), metadata: Meta.optional() });

export const ProductSearch = z.object({
  results: z
    .array(z.object({ opc: z.string(), name: z.string().optional(), product_codes: z.array(z.string()).optional() }))
    .default([]),
  metadata: Meta.optional(),
});

/** PUT /listings/by-sku answers per SKU: either the updated listing or an error string. */
export const BySkuResponse = z.object({
  success: z.boolean().optional(),
  results: z
    .union([
      z.array(z.object({ sku: z.string(), error: z.string().optional() }).passthrough()),
      z.record(z.string(), z.object({ status: z.string().optional(), error: z.string().optional() })),
    ])
    .optional(),
});

export const CreateListingResponse = z.object({
  success: z.boolean().optional(),
  results: z.unknown().optional(),
  error: z.unknown().optional(),
});

export const OrderProduct = z.object({
  onbuy_internal_reference: z.union([z.string(), z.number()]),
  name: z.string().optional(),
  sku: z.string().optional().nullable(),
  opc: z.string().optional(),
  quantity: z.coerce.number(),
  quantity_dispatched: z.coerce.number().optional(),
  unit_price: z.union([z.string(), z.number()]).optional(),
});

/** Only the fields we use. The order carries the buyer's name, email, phone and addresses; they are never parsed. */
export const Order = z.object({
  order_id: z.string(),
  onbuy_internal_reference: z.union([z.string(), z.number()]).optional(),
  date: z.string(),
  updated_at: z.string().optional().nullable(),
  cancelled_at: z.string().optional().nullable(),
  status: z.string(),
  currency_code: z.string().optional(),
  products: z.array(OrderProduct).default([]),
});

export const OrdersPage = z.object({ results: z.array(Order).default([]), metadata: Meta.optional() });
export const OrderView = z.object({ results: Order });
