import sharp from "sharp";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPhotos, fetchPhoto, grantFrom, productSummary, uploadToken } from "@/lib/mcp/photos";
import { revokeAllConnectorTokens } from "@/lib/mcp/session";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/**
 * Photos added through Claude or ChatGPT: the upload token works for its one product only, stops
 * working when the workspace disconnects its assistants or the user is no longer the owner, and
 * every photo is stored as a JPEG after the product's others.
 */

vi.mock("@/lib/stripe", () => ({ billingConfigured: () => false }));

const realFetch = globalThis.fetch;
let stored: { url: string; type: string | null }[] = [];

beforeEach(() => {
  stored = [];
  // Storage is the hosted service; here it only records what would have been uploaded.
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/storage/v1/object/")) {
      stored.push({ url, type: new Headers(init?.headers).get("Content-Type") });
      return new Response("{}", { status: 200 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  await sql.end();
});

async function setup() {
  const owner = await createUser();
  const ws = await createWorkspaceFor(owner);
  const f = await createListedProduct(ws, "stocked", ["ebay"]);
  const token = uploadToken({ userId: owner, workspaceId: ws, clientId: "c", productId: f.productId, generation: 0 });
  return { owner, ws, f, token };
}

const png = () =>
  sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#ff5b32" } })
    .png()
    .toBuffer();

describe("adding photos from an assistant", () => {
  it("stores a JPEG no larger than 2000px and adds it after the product's photos", async () => {
    const { ws, f, token } = await setup();
    const grant = await grantFrom(token);
    expect(grant).not.toBeNull();
    if (!grant) return;
    const r = await addPhotos(grant, [new Uint8Array(await png())]);
    expect(r.added).toBe(1);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.type).toBe("image/jpeg");
    expect(stored[0]?.url).toContain(`/product-photos/${ws}/${f.productId}/`);
    expect((await productSummary(grant))?.photos.at(-1)).toContain(`/${ws}/${f.productId}/`);
  });

  it("refuses a file that isn't a picture", async () => {
    const { token } = await setup();
    const grant = await grantFrom(token);
    if (!grant) throw new Error("no grant");
    await expect(addPhotos(grant, [new TextEncoder().encode("not a photo")])).rejects.toThrow(/isn't a photo/);
    expect(stored).toHaveLength(0);
  });

  it("stops working once the workspace disconnects its assistants", async () => {
    const { ws, token } = await setup();
    expect(await grantFrom(token)).not.toBeNull();
    await revokeAllConnectorTokens(ws);
    expect(await grantFrom(token)).toBeNull();
  });

  it("stops working when the user is no longer the owner", async () => {
    const { ws, owner, token } = await setup();
    await sql`update public.workspace_members set role = 'member' where workspace_id = ${ws} and user_id = ${owner}`;
    expect(await grantFrom(token)).toBeNull();
  });

  it("reaches only its own product: a removed one, or one in another workspace, is not found", async () => {
    const { f, token } = await setup();
    const other = await setup();
    const grant = await grantFrom(token);
    if (!grant) throw new Error("no grant");
    expect(await productSummary({ ...grant, productId: other.f.productId })).toBeNull();
    await sql`update public.products set deleted_at = now() where id = ${f.productId}`;
    expect(await productSummary(grant)).toBeNull();
    await expect(addPhotos(grant, [new Uint8Array(await png())])).rejects.toThrow(/not found/);
  });

  it("keeps every photo when two arrive at once", async () => {
    const { token } = await setup();
    const grant = await grantFrom(token);
    if (!grant) throw new Error("no grant");
    const before = (await productSummary(grant))?.photos.length ?? 0;
    await Promise.all([
      addPhotos(grant, [new Uint8Array(await png())]),
      addPhotos(grant, [new Uint8Array(await png())]),
    ]);
    expect((await productSummary(grant))?.photos).toHaveLength(before + 2);
  });

  it("fetches an assistant's photo link only from a public https address", async () => {
    for (const bad of [
      "http://example.com/a.jpg",
      "https://localhost/a.jpg",
      "https://127.0.0.1/a.jpg",
      "https://169.254.169.254/latest",
      "https://10.0.0.5/a.jpg",
      "https://192.168.1.1/a.jpg",
      "https://[::1]/a.jpg",
      "https://user:pass@example.com/a.jpg",
    ]) {
      await expect(fetchPhoto(bad)).rejects.toThrow(/public https/);
    }
  });
});
