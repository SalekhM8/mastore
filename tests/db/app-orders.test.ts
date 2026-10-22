import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as activityGET } from "@/app/api/app/v1/activity/route";
import { GET as ordersGET } from "@/app/api/app/v1/orders/route";
import { POST as dismissPOST } from "@/app/api/app/v1/problems/[id]/dismiss/route";
import { POST as decidePOST } from "@/app/api/app/v1/returns/[id]/route";
import { GET as returnsGET } from "@/app/api/app/v1/returns/route";
import { POST as retryPOST } from "@/app/api/app/v1/updates/[jobId]/retry/route";
import { GET as updatesGET } from "@/app/api/app/v1/updates/route";
import type { ActivityResponse, OrdersResponse, ReturnsResponse, UpdatesResponse } from "@/contract/app-v1";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

const billing = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/stripe", () => ({ billingConfigured: () => billing.configured }));

// A token is "user:<id>". Database functions called as the seller run with that user's rights for real.
vi.mock("@supabase/supabase-js", async () => {
  const setup = await import("./setup");
  return {
    isAuthRetryableFetchError: () => false,
    createClient: (_url: string, _key: string, opts?: { global?: { headers?: Record<string, string> } }) => ({
      auth: {
        getClaims: async (token: string) =>
          token.startsWith("user:")
            ? { data: { claims: { sub: token.slice(5), email: null } }, error: null }
            : { data: null, error: new Error("invalid JWT") },
      },
      rpc: async (_name: string, args: { p_job_id: string }) => {
        const user = (opts?.global?.headers?.Authorization ?? "").replace("Bearer user:", "");
        try {
          await setup.asUser(user, (tx) => tx`select public.retry_push_job(${args.p_job_id})`);
          return { data: null, error: null };
        } catch (e) {
          return { data: null, error: { code: (e as { code?: string }).code ?? "P0001", message: String(e) } };
        }
      },
    }),
  };
});

const pushes = vi.hoisted(() => ({ requested: [] as string[] }));
vi.mock("@/jobs/push", async (orig) => ({
  ...(await orig<typeof import("@/jobs/push")>()),
  requestPushesOrRun: async (ids: readonly string[]) => {
    pushes.requested.push(...ids);
    return { sent: ids.length, ran: 0 };
  },
}));

afterAll(async () => {
  await sql.end();
});

beforeEach(() => {
  billing.configured = true;
  pushes.requested = [];
});

const get = (user: string, path: string) =>
  new Request(`https://mastorehq.com/api/app/v1/${path}`, { headers: { authorization: `Bearer user:${user}` } });
const post = (user: string, path: string, body?: unknown) =>
  new Request(`https://mastorehq.com/api/app/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer user:${user}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = <P>(p: P) => ({ params: Promise.resolve(p) });

async function onPlan(ws: string, plan: "starter" | "growth") {
  await sql`
    update public.workspaces set billing_status = 'active', plan = ${plan},
      stripe_subscription_id = ${`sub_${randomUUID()}`}, feature_flags = '{}'::jsonb where id = ${ws}`;
}

async function owned(plan: "starter" | "growth" = "growth") {
  const owner = await createUser();
  const ws = await createWorkspaceFor(owner);
  await onPlan(ws, plan);
  return { owner, ws };
}

async function sale(f: { workspaceId: string; skuId: string; accounts: Record<string, string> }, ch: string) {
  await apply(sql, { workspaceId: f.workspaceId, skuId: f.skuId, kind: "restock", delta: 5, key: randomUUID() });
  await sql`select public.apply_ledger_event(${f.workspaceId}, ${f.skuId}, 'sale', -1, ${randomUUID()}, 'test',
    ${f.accounts[ch]}, null, now(), ${sql.json({ external_order_id: `o-${randomUUID().slice(0, 6)}`, unit_price_minor: 1250 })})`;
}

describe("Orders", () => {
  it("shows Sales figures where the workspace has them, and nothing about why where it doesn't", async () => {
    const growth = await owned("growth");
    const f = await createListedProduct(growth.ws, "stocked", ["ebay"]);
    await sale(f, "ebay");
    const r = (await (await ordersGET(get(growth.owner, "orders?days=7"), params({}))).json()) as OrdersResponse;
    expect(r.sales?.days).toBe(7);
    expect(r.sales?.tiles[0]).toMatchObject({ label: "Revenue", value: "£12.50" });
    expect(r.sales?.byMarketplace).toEqual([
      { channel: "ebay", channelName: "eBay", revenue: "£12.50", share: 100, orders: 1, units: 1 },
    ]);
    // As the web: a UK day for each day the period touches, both ends included.
    expect(r.sales?.daily).toHaveLength(8);

    const starter = await owned("starter");
    const s = (await (await ordersGET(get(starter.owner, "orders"), params({}))).json()) as OrdersResponse;
    expect(s.sales).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/plan|upgrade|growth|starter|price/i);
  });
});

describe("Updates", () => {
  it("lists problems in the web's words with where to fix them, stopped updates and recent ones", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    await sql`insert into public.incidents (workspace_id, kind, severity, sku_id, channel_account_id) values
      (${ws}, 'oversell', 1, ${f.skuId}, ${f.accounts.ebay}),
      (${ws}, 'auth_revoked', 1, null, ${f.accounts.etsy})`;
    await sql`insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, status, last_error, desired)
      values (${ws}, ${f.accounts.ebay}, ${f.listings.ebay}, 'stock', 'dead', ${sql.json({ message: "Item ended" })}, ${sql.json({ quantity: 3 })})`;
    const u = (await (await updatesGET(get(owner, "updates"), params({}))).json()) as UpdatesResponse;
    const oversell = u.problems.find((p) => p.title.includes("sold after it had sold out"));
    expect(oversell).toMatchObject({
      severe: true,
      dismissible: true,
      open: { kind: "product", productId: f.productId },
    });
    const revoked = u.problems.find((p) => p.title === "Etsy has disconnected");
    expect(revoked).toMatchObject({ dismissible: false, open: null });
    expect(revoked?.note).toBe("Reconnect Etsy on mastorehq.com.");
    expect(u.stopped).toEqual([
      expect.objectContaining({
        channelName: "eBay",
        productId: f.productId,
        change: "Quantity → 3",
        why: "Item ended",
      }),
    ]);
    expect(u.recent[0]).toMatchObject({
      status: { label: "Stopped", tone: "bad" },
      detail: "Item ended",
      failed: true,
    });
  });

  it("retries a stopped update as the seller, and never another workspace's", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const [job] = await sql<{ id: string }[]>`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, status, desired)
      values (${ws}, ${f.accounts.ebay}, ${f.listings.ebay}, 'stock', 'dead', ${sql.json({ quantity: 1 })}) returning id`;
    const other = await owned();
    const theirs = await retryPOST(post(other.owner, `updates/${job.id}/retry`), params({ jobId: job.id }));
    expect((await theirs.json()).error.message).toBe(
      "That update could not be found. Pull down to refresh and try again.",
    );
    const res = await retryPOST(post(owner, `updates/${job.id}/retry`), params({ jobId: job.id }));
    expect((await res.json()).notice).toBe("Sending it again now. It shows under Recent updates.");
    const [after] = await sql<{ status: string }[]>`select status from public.push_jobs where id = ${job.id}`;
    expect(after.status).toBe("queued");
    expect(pushes.requested).toEqual([job.id]);
  });

  it("dismisses one's own problem only", async () => {
    const { owner, ws } = await owned();
    const [inc] = await sql<
      { id: string }[]
    >`insert into public.incidents (workspace_id, kind) values (${ws}, 'drift') returning id`;
    const other = await owned();
    const theirs = await dismissPOST(post(other.owner, `problems/${inc.id}/dismiss`), params({ id: inc.id }));
    expect((await theirs.json()).error.message).toBe(
      "That problem can't be dismissed: it is closed already, or closes by itself once fixed.",
    );
    const [still] = await sql<{ status: string }[]>`select status from public.incidents where id = ${inc.id}`;
    expect(still.status).not.toBe("resolved");
    const res = await dismissPOST(post(owner, `problems/${inc.id}/dismiss`), params({ id: inc.id }));
    expect((await res.json()).notice).toBe("Dismissed.");
    // A disconnected marketplace closes only when it is connected again.
    const [revoked] = await sql<{ id: string }[]>`
      insert into public.incidents (workspace_id, kind) values (${ws}, 'auth_revoked') returning id`;
    const no = await dismissPOST(post(owner, `problems/${revoked.id}/dismiss`), params({ id: revoked.id }));
    expect(no.status).toBe(400);
    const [open] = await sql<{ status: string }[]>`select status from public.incidents where id = ${revoked.id}`;
    expect(open.status).not.toBe("resolved");
  });

  it("pages all activity, newest first", async () => {
    const { owner, ws } = await owned();
    for (let i = 0; i < 55; i++) {
      await sql`insert into public.activity_log (workspace_id, level, message, created_at)
        values (${ws}, 'info', ${`line ${i}`}, now() - make_interval(secs => ${55 - i}))`;
    }
    const first = (await (await activityGET(get(owner, "activity"), params({}))).json()) as ActivityResponse;
    expect(first.items).toHaveLength(50);
    expect(first.items[0].message).toBe("line 54");
    expect(first.next).toBe(50);
    const rest = (await (await activityGET(get(owner, "activity?offset=50"), params({}))).json()) as ActivityResponse;
    expect(rest.items.map((a) => a.message)).toEqual(["line 4", "line 3", "line 2", "line 1", "line 0"]);
    expect(rest.next).toBeNull();
  });
});

describe("Returns", () => {
  it("puts a return back on sale through the ledger, once, and never another workspace's", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const [r] = await sql<{ id: string }[]>`
      insert into public.return_requests (workspace_id, channel_account_id, sku_id, external_order_id, external_line_id, quantity, occurred_at, reason)
      values (${ws}, ${f.accounts.ebay}, ${f.skuId}, 'o-77', 'l1', 1, now(), 'Not as described') returning id`;
    const list = (await (await returnsGET(get(owner, "returns"), params({}))).json()) as ReturnsResponse;
    expect(list.pending[0]?.line).toMatch(/^eBay · order o-77 · ×1 · .+ · Not as described$/);

    const other = await owned();
    const theirs = await decidePOST(post(other.owner, `returns/${r.id}`, { restock: true }), params({ id: r.id }));
    expect((await theirs.json()).error.message).toBe("That return was not found.");

    const res = await decidePOST(post(owner, `returns/${r.id}`, { restock: true }), params({ id: r.id }));
    expect((await res.json()).notice).toBe("Put back on sale everywhere.");
    const [stock] = await sql<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${f.skuId}`;
    expect(stock.on_hand).toBe(1);
    const again = await decidePOST(post(owner, `returns/${r.id}`, { restock: false }), params({ id: r.id }));
    expect((await again.json()).notice).toBe("That return was already decided.");
    const done = (await (await returnsGET(get(owner, "returns"), params({}))).json()) as ReturnsResponse;
    expect(done.decided[0]?.outcome).toBe("Put back on sale");
  });
});
