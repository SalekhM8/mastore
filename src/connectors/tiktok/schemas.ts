import { z } from "zod";

/** Every TikTok Shop response is parsed with one of these before anything is read from it. */

export const Envelope = z.object({
  code: z.number().int(),
  message: z.string().default(""),
  request_id: z.string().optional(),
  data: z.unknown().optional(),
});

export const TokenData = z.object({
  access_token: z.string().min(1),
  access_token_expire_in: z.number().int(),
  refresh_token: z.string().min(1),
  refresh_token_expire_in: z.number().int(),
  open_id: z.string().optional(),
  seller_name: z.string().optional(),
  seller_base_region: z.string().optional(),
  user_type: z.number().int().optional(),
});

export const Shops = z.object({
  shops: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        region: z.string().optional(),
        seller_type: z.string().optional(),
        cipher: z.string(),
        code: z.string().optional(),
      }),
    )
    .default([]),
});

export const Warehouses = z.object({
  warehouses: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        type: z.string().optional(),
        sub_type: z.string().optional(),
        effect_status: z.string().optional(),
        is_default: z.boolean().optional(),
      }),
    )
    .default([]),
});

export const UploadedImage = z.object({ uri: z.string(), url: z.string().optional() });

const Price = z.object({
  currency: z.string().optional(),
  sale_price: z.string().optional(),
  tax_exclusive_price: z.string().optional(),
});

const Inventory = z.object({ warehouse_id: z.string().optional(), quantity: z.number().int().optional() });

export const SkuSummary = z.object({
  id: z.string(),
  seller_sku: z.string().optional(),
  price: Price.optional(),
  inventory: z.array(Inventory).default([]),
  /** EAN, UPC or ISBN, when the seller entered one. */
  identifier_code: z.object({ code: z.string().optional(), type: z.string().optional() }).optional(),
});

export const PRODUCT_STATUSES = [
  "DRAFT",
  "PENDING",
  "FAILED",
  "ACTIVATE",
  "SELLER_DEACTIVATED",
  "PLATFORM_DEACTIVATED",
  "FREEZE",
  "DELETED",
] as const;

export const ProductSummary = z.object({
  id: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  create_time: z.number().int().optional(),
  update_time: z.number().int().optional(),
  skus: z.array(SkuSummary).default([]),
});

export const ProductSearch = z.object({
  products: z.array(ProductSummary).default([]),
  total_count: z.number().int().optional(),
  next_page_token: z.string().optional(),
});

export const ProductDetail = ProductSummary.extend({
  description: z.string().optional(),
  brand: z.object({ id: z.string().optional(), name: z.string().optional() }).optional(),
  main_images: z.array(z.object({ uri: z.string().optional(), urls: z.array(z.string()).default([]) })).default([]),
  audit_failed_reasons: z
    .array(z.object({ reasons: z.array(z.string()).default([]), suggestions: z.array(z.string()).default([]) }))
    .default([]),
});

export const CreatedProduct = z.object({
  product_id: z.string(),
  skus: z.array(z.object({ id: z.string(), seller_sku: z.string().optional() })).default([]),
  warnings: z.array(z.object({ message: z.string() })).default([]),
});

export const ORDER_STATUSES = [
  "UNPAID",
  "ON_HOLD",
  "AWAITING_SHIPMENT",
  "AWAITING_COLLECTION",
  "PARTIALLY_SHIPPING",
  "IN_TRANSIT",
  "DELIVERED",
  "COMPLETED",
  "CANCELLED",
] as const;

/** One line item is one unit on TikTok Shop; a basket of three of a SKU is three lines. */
export const LineItem = z.object({
  id: z.string(),
  product_id: z.string().optional(),
  sku_id: z.string().optional(),
  seller_sku: z.string().optional(),
  currency: z.string().optional(),
  sale_price: z.string().optional(),
  original_price: z.string().optional(),
  display_status: z.string().optional(),
});

/** Only the fields we use. The order carries a recipient address; it is never parsed. */
export const Order = z.object({
  id: z.string(),
  status: z.string(),
  create_time: z.number().int(),
  update_time: z.number().int().optional(),
  paid_time: z.number().int().optional().nullable(),
  cancel_time: z.number().int().optional().nullable(),
  line_items: z.array(LineItem).default([]),
});

export const OrderSearch = z.object({
  orders: z.array(Order).default([]),
  total_count: z.number().int().optional(),
  next_page_token: z.string().optional(),
});

export const OrdersById = z.object({ orders: z.array(Order).default([]) });

/** Webhook envelope. `type` is numeric and not reliably documented; the data shape names the topic. */
export const WebhookBody = z.object({
  type: z.number().int().optional(),
  tts_notification_id: z.string().optional(),
  /** Absent on some seller-level events (inventory changes), which name the shop as data.seller_id. */
  shop_id: z.string().optional(),
  seller_open_id: z.string().optional(),
  timestamp: z.number().int().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
