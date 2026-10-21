import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getChannelAccount } from "@/db/channel-accounts";
import type { RemoteListing } from "@/domain/channels/types";
import { inngest } from "@/jobs/client";
import { importPage } from "@/jobs/import";
import { applyReview, loadReview, waitingCount } from "@/lib/operations/review";
import { createUser, createWorkspaceFor, sql } from "./setup";

/**
 * The check after an import, against real Postgres: a seller with the same mug on two shops (no
 * matching SKUs) gets one suggestion, a size variant is never suggested, and confirming merges the
 * mug into one product with one stock count and starts syncing every waiting listing.
 */

let userId: string;
let ws: string;

async function shop(workspaceId: string, name: string): Promise<string> {
  const [a] = await sql<{ id: string }[]>`
    insert into public.channel_accounts (workspace_id, channel, external_account_id, display_name, marketplace, status, sync_enabled)
    values (${workspaceId}, 'storefront', ${`${name}-${randomUUID().slice(0, 6)}`}, ${name}, 'GB', 'healthy', true) returning id`;
  return a?.id as string;
}

function listing(title: string, quantity: number, photo?: string): RemoteListing {
  return {
    externalListingId: randomUUID(),
    externalIds: {},
    title,
    quantity,
    price: { amountMinor: 1200, currency: "GBP" },
    status: "active",
    photoUrls: photo ? [photo] : [],
  };
}

async function importInto(accountId: string, items: RemoteListing[]): Promise<void> {
  const row = await getChannelAccount(accountId);
  if (!row) throw new Error("no account");
  await importPage(row, items);
}

beforeAll(async () => {
  // No job runner in tests: sending fails at once, so pushes run inline as they do when Inngest is away.
  vi.spyOn(inngest, "send").mockRejectedValue(new Error("no job runner in tests"));
  userId = await createUser();
  ws = await createWorkspaceFor(userId);
});
afterAll(async () => {
  await sql.end();
});

describe("import check", () => {
  it("suggests the same mug across two shops, never its 500ml variant, and keeps the photos", async () => {
    const a = await shop(ws, "Shop A");
    const b = await shop(ws, "Shop B");
    await importInto(a, [listing("Blue Ceramic Mug 350ml", 5, "https://img.example/mug-a.jpg")]);
    await importInto(b, [
      listing("blue ceramic mug, 350 ml", 3, "https://img.example/mug-b.jpg"),
      listing("Blue Ceramic Mug 500ml", 4),
      listing("Oak chopping board", 2),
    ]);

    expect(await waitingCount(ws)).toBe(4);
    const review = await loadReview(ws);
    expect(review.waiting).toBe(4);
    expect(review.groups).toHaveLength(1);
    const g = review.groups[0];
    expect(g?.reason).toBe("title");
    expect(g?.strong).toBe(true);
    expect(g?.suggestedStock).toBe(3);
    expect(g?.products.map((p) => p.title).sort()).toEqual(["Blue Ceramic Mug 350ml", "blue ceramic mug, 350 ml"]);
    expect(g?.products.every((p) => p.photo?.startsWith("https://img.example/"))).toBe(true);
  });

  it("confirming merges the mug into one product with one stock count and syncs everything", async () => {
    const review = await loadReview(ws);
    const ids = review.groups[0]?.products.map((p) => p.productId) ?? [];
    const r = await applyReview({ workspaceId: ws, userId }, [{ productIds: ids, merge: true, stock: 3 }]);
    expect(r).toEqual({ merged: 1, keptApart: 0, syncing: 4, madeStocked: 0 });
    expect(await waitingCount(ws)).toBe(0);

    const live = await sql<{ id: string; deleted_at: string | null }[]>`
      select id, deleted_at from public.products where id in ${sql(ids)}`;
    expect(live.filter((p) => p.deleted_at === null)).toHaveLength(1);
    const keepId = live.find((p) => p.deleted_at === null)?.id as string;
    const [stock] = await sql<{ on_hand: number; listings: number }[]>`
      select st.on_hand, (select count(*)::int from public.channel_listings l where l.sku_id = s.id and l.managed) as listings
      from public.skus s join public.sku_stock st on st.sku_id = s.id where s.product_id = ${keepId} and s.deleted_at is null`;
    expect(stock).toEqual({ on_hand: 3, listings: 2 });
    expect((await loadReview(ws)).waiting).toBe(0);
  });

  it("'different items' is remembered: the pair is not suggested again after the next import", async () => {
    const other = await createWorkspaceFor(userId);
    const a = await shop(other, "Shop A");
    const b = await shop(other, "Shop B");
    await importInto(a, [listing("Lavender soy candle 200g", 4)]);
    await importInto(b, [listing("Lavender Soy Candle 200g", 6)]);
    const first = await loadReview(other);
    expect(first.groups).toHaveLength(1);
    const ids = first.groups[0]?.products.map((p) => p.productId) ?? [];
    const r = await applyReview({ workspaceId: other, userId }, [{ productIds: ids, merge: false, stock: 0 }]);
    expect(r).toEqual({ merged: 0, keptApart: 1, syncing: 2, madeStocked: 0 });

    // A new listing arrives later: the candles must not come back as a suggestion.
    await importInto(b, [listing("Oak chopping board", 1)]);
    const again = await loadReview(other);
    expect(again.waiting).toBe(1);
    expect(again.groups).toHaveLength(0);
    const candles = await sql<
      { deleted_at: string | null }[]
    >`select deleted_at from public.products where id in ${sql(ids)}`;
    expect(candles.every((p) => p.deleted_at === null)).toBe(true);
  });

  it("refuses to merge two listings on the same shop", async () => {
    const third = await createWorkspaceFor(userId);
    const a = await shop(third, "Shop A");
    await importInto(a, [listing("Red tote bag", 1), listing("Red tote bag", 1)]);
    const products = await sql<{ id: string }[]>`select id from public.products where workspace_id = ${third}`;
    await expect(
      applyReview({ workspaceId: third, userId }, [{ productIds: products.map((p) => p.id), merge: true, stock: 1 }]),
    ).rejects.toThrow(/same marketplace account/);
  });
});
