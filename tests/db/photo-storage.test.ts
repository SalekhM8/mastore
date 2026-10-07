import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, createUser, createWorkspaceFor, sql } from "./setup";

/** Sellers can only write photos into their own workspace's folder of the product-photos bucket. */

let userA: string;
let userB: string;
let wsA: string;
let wsB: string;

beforeAll(async () => {
  userA = await createUser();
  userB = await createUser();
  wsA = await createWorkspaceFor(userA);
  wsB = await createWorkspaceFor(userB);
});
afterAll(async () => {
  // Storage blocks direct deletes; test objects are left in the throwaway local database.
  await sql.end();
});

async function upload(userId: string, name: string): Promise<"ok" | "denied"> {
  try {
    await asUser(
      userId,
      (tx) => tx`insert into storage.objects (bucket_id, name, owner_id) values ('product-photos', ${name}, ${userId})`,
    );
    return "ok";
  } catch {
    return "denied";
  }
}

describe("product-photos bucket", () => {
  it("is public so marketplaces can fetch photos by URL", async () => {
    const [b] = await sql`select public, allowed_mime_types from storage.buckets where id = 'product-photos'`;
    expect(b?.public).toBe(true);
    expect(b?.allowed_mime_types).toContain("image/jpeg");
  });

  it("allows writes into the caller's own workspace folder only", async () => {
    expect(await upload(userA, `${wsA}/${randomUUID()}/${randomUUID()}.jpg`)).toBe("ok");
    expect(await upload(userA, `${wsB}/${randomUUID()}/${randomUUID()}.jpg`)).toBe("denied");
    expect(await upload(userA, `not-a-uuid/${randomUUID()}.jpg`)).toBe("denied");
    expect(await upload(userA, `${randomUUID()}.jpg`)).toBe("denied");
  });
});

describe("realtime publication", () => {
  it("broadcasts stock, listings and activity", async () => {
    const rows = await sql<{ tablename: string }[]>`
      select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'`;
    expect(rows.map((r) => r.tablename).sort()).toEqual(
      expect.arrayContaining(["activity_log", "channel_listings", "sku_stock"]),
    );
  });
});
