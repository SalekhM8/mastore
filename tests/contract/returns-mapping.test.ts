import { describe, expect, it } from "vitest";
import { orderToInbound } from "@/connectors/depop/orders";
import { Order } from "@/connectors/depop/schemas";
import { receiptToInbound } from "@/connectors/etsy/orders";
import { Receipt } from "@/connectors/etsy/schemas";

/** Refunds after dispatch become returns that wait for the seller; the sale they belong to still stands. */

describe("Etsy refunds", () => {
  const base = {
    receipt_id: 9001,
    created_timestamp: 1790000000,
    updated_timestamp: 1790100000,
    is_paid: true,
    transactions: [{ transaction_id: 77, listing_id: 55, quantity: 1 }],
  };
  it("a fully refunded, shipped receipt is a sale plus a return", () => {
    const events = receiptToInbound(Receipt.parse({ ...base, status: "Fully Refunded", is_shipped: true }));
    expect(events.map((e) => e.type)).toEqual(["sale", "return"]);
    expect(events[1]).toMatchObject({
      externalOrderId: "9001",
      externalLineId: "77",
      quantity: 1,
      reason: "refunded on Etsy",
    });
  });
  it("a refund before dispatch is not a return", () => {
    const events = receiptToInbound(Receipt.parse({ ...base, status: "Fully Refunded", is_shipped: false }));
    expect(events.map((e) => e.type)).toEqual(["sale"]);
  });
});

describe("Depop refunds", () => {
  it("a refunded order is a sale plus a return", () => {
    const events = orderToInbound(
      Order.parse({
        purchase_id: "P1",
        status: "REFUNDED",
        created_at: "2026-10-01T10:00:00Z",
        refund_summary: { refund_date: "2026-10-05T10:00:00Z" },
        line_items: [{ purchase_item_id: 3, product_id: 8, sku: "TEE-1", sold_price: "12.00" }],
      }),
    );
    expect(events.map((e) => e.type)).toEqual(["sale", "return"]);
    expect(events[1]).toMatchObject({ externalLineId: "3", occurredAt: "2026-10-05T10:00:00Z" });
  });
});
