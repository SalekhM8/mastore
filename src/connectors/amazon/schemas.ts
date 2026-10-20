import { z } from "zod";

/** Every Amazon response is parsed with one of these before anything is read from it. */

export const TokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().optional(),
  expires_in: z.number().int().positive(),
});

export const OAuthError = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

export const ApiError = z.object({
  code: z.string(),
  message: z.string(),
  details: z.string().optional(),
});
export const ErrorBody = z.object({ errors: z.array(ApiError).default([]) });

/** SP-API money: amount is a decimal string in the Orders API and a number in Listings. */
export const OrdersMoney = z.object({ CurrencyCode: z.string(), Amount: z.string() });
export const ListingsMoney = z.object({ currencyCode: z.string(), amount: z.union([z.number(), z.string()]) });

export function toMinor(value: string | number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return Number.NaN;
  return Math.round(n * 100);
}

// Sellers API

export const MarketplaceParticipations = z.object({
  payload: z
    .array(
      z.object({
        marketplace: z.object({
          id: z.string(),
          name: z.string().optional(),
          countryCode: z.string().optional(),
          defaultCurrencyCode: z.string().optional(),
        }),
        participation: z.object({ isParticipating: z.boolean(), hasSuspendedListings: z.boolean().optional() }),
        storeName: z.string().optional(),
      }),
    )
    .default([]),
});

// Listings Items API

export const Issue = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(["ERROR", "WARNING", "INFO"]),
  attributeNames: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
});

// Listings Restrictions API

export const Restrictions = z.object({
  restrictions: z
    .array(
      z.object({
        conditionType: z.string().optional(),
        reasons: z
          .array(
            z.object({
              reasonCode: z.string().optional(),
              message: z.string(),
              links: z.array(z.object({ resource: z.string(), title: z.string().optional() })).optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export const SubmissionResponse = z.object({
  sku: z.string(),
  status: z.enum(["ACCEPTED", "INVALID", "VALID"]),
  submissionId: z.string(),
  issues: z.array(Issue).default([]),
  identifiers: z.array(z.object({ marketplaceId: z.string().optional(), asin: z.string().optional() })).optional(),
});

export const ListingSummary = z.object({
  marketplaceId: z.string(),
  asin: z.string().optional(),
  productType: z.string().optional(),
  conditionType: z.string().optional(),
  status: z.array(z.string()).default([]),
  itemName: z.string().optional(),
  mainImage: z.object({ link: z.string() }).optional(),
});

export const ListingItem = z.object({
  sku: z.string(),
  summaries: z.array(ListingSummary).default([]),
  offers: z
    .array(
      z.object({
        marketplaceId: z.string(),
        offerType: z.string().optional(),
        price: ListingsMoney,
      }),
    )
    .default([]),
  fulfillmentAvailability: z
    .array(z.object({ fulfillmentChannelCode: z.string(), quantity: z.number().int().optional() }))
    .default([]),
  issues: z.array(Issue).default([]),
  /** The seller's own submitted values. Only the price is read. */
  attributes: z
    .object({
      purchasable_offer: z
        .array(
          z.object({
            marketplace_id: z.string().optional(),
            audience: z.string().optional(),
            our_price: z
              .array(z.object({ schedule: z.array(z.object({ value_with_tax: z.number() })).default([]) }))
              .default([]),
          }),
        )
        .optional(),
      fulfillment_availability: z
        .array(z.object({ fulfillment_channel_code: z.string().optional(), quantity: z.number().int().optional() }))
        .optional(),
    })
    .passthrough()
    .optional(),
});

export const ListingSearchResults = z.object({
  numberOfResults: z.number().int().optional(),
  pagination: z.object({ nextToken: z.string().optional(), previousToken: z.string().optional() }).optional(),
  items: z.array(ListingItem).default([]),
});

// Catalog Items API

export const CatalogSearchResults = z.object({
  numberOfResults: z.number().int().optional(),
  items: z
    .array(
      z.object({
        asin: z.string(),
        summaries: z
          .array(z.object({ marketplaceId: z.string(), itemName: z.string().optional(), brand: z.string().optional() }))
          .default([]),
        productTypes: z.array(z.object({ marketplaceId: z.string(), productType: z.string() })).default([]),
      }),
    )
    .default([]),
});

// Orders API

export const ORDER_STATUSES = [
  "Pending",
  "Unshipped",
  "PartiallyShipped",
  "Shipped",
  "Canceled",
  "Unfulfillable",
  "InvoiceUnconfirmed",
  "PendingAvailability",
] as const;

export const Order = z.object({
  AmazonOrderId: z.string(),
  PurchaseDate: z.string(),
  LastUpdateDate: z.string(),
  OrderStatus: z.string(),
  MarketplaceId: z.string().optional(),
  FulfillmentChannel: z.enum(["MFN", "AFN"]).optional(),
});

export const OrdersResponse = z.object({
  payload: z.object({ Orders: z.array(Order).default([]), NextToken: z.string().optional() }),
});

export const OrderResponse = z.object({ payload: Order });

export const OrderItem = z.object({
  OrderItemId: z.string(),
  ASIN: z.string(),
  SellerSKU: z.string().optional(),
  QuantityOrdered: z.number().int(),
  QuantityShipped: z.number().int().optional(),
  ItemPrice: OrdersMoney.optional(),
  /** The buyer asked to cancel; Amazon has not decided yet. */
  BuyerRequestedCancel: z
    .object({
      IsBuyerRequestedCancel: z.union([z.boolean(), z.string()]).optional(),
      BuyerCancelReason: z.string().optional(),
    })
    .optional(),
});

export const OrderItemsResponse = z.object({
  payload: z.object({
    AmazonOrderId: z.string(),
    OrderItems: z.array(OrderItem).default([]),
    NextToken: z.string().optional(),
  }),
});

// Notifications (ORDER_CHANGE, payload version 1.0), as delivered to SQS or EventBridge

export const OrderChangeNotification = z.object({
  NotificationVersion: z.string().optional(),
  NotificationType: z.string(),
  PayloadVersion: z.string().optional(),
  EventTime: z.string(),
  Payload: z.object({
    OrderChangeNotification: z.object({
      NotificationLevel: z.string().optional(),
      SellerId: z.string(),
      AmazonOrderId: z.string(),
      OrderChangeType: z.string(),
      OrderChangeTrigger: z.object({ TimeOfOrderChange: z.string().nullable().optional(), ChangeReason: z.string() }),
      Summary: z.object({
        MarketplaceId: z.string(),
        OrderStatus: z.string(),
        PurchaseDate: z.string().nullable().optional(),
        FulfillmentType: z.string().optional(),
        OrderItems: z
          .array(
            z.object({
              OrderItemId: z.string(),
              SellerSKU: z.string(),
              Quantity: z.number().int(),
              QuantityShipped: z.number().int().optional(),
              IsBuyerRequestedCancel: z.boolean().optional(),
            }),
          )
          .default([]),
      }),
    }),
  }),
  NotificationMetadata: z
    .object({
      ApplicationId: z.string().optional(),
      SubscriptionId: z.string().optional(),
      PublishTime: z.string().optional(),
      NotificationId: z.string().optional(),
    })
    .optional(),
});

/** Any notification envelope, used to name the topic before we know the type. */
export const NotificationEnvelope = z.object({
  NotificationType: z.string(),
  EventTime: z.string().optional(),
  NotificationMetadata: z.object({ NotificationId: z.string().optional() }).optional(),
});
