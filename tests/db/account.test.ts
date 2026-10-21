import type Stripe from "stripe";
import { afterAll, describe, expect, it } from "vitest";
import { exportProducts, exportSales, requestClosure } from "@/db/account";
import { upsertInvite } from "@/db/team";
import { processStripeEvent } from "@/jobs/billing";
import { runClosures } from "@/jobs/closure";
import { applyPlansAfterTrial } from "@/jobs/lifecycle";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** Trial plans, seat cuts, closure and export against real Postgres. */

const RUN = Math.random().toString(36).slice(2, 8);
const D = 86_400_000;

function event(id: string, type: string, object: Record<string, unknown>): Stripe.Event {
  return { id, type, data: { object }, created: 0, object: "event" } as unknown as Stripe.Event;
}

async function tokenGen(ws: string): Promise<number> {
  const [r] = await sql<
    { g: string | null }[]
  >`select settings->>'mcp_token_gen' as g from public.workspaces where id = ${ws}`;
  return Number(r?.g ?? 0);
}

afterAll(async () => {
  await sql.end();
});

describe("a smaller plan chosen during the trial", () => {
  it("keeps Growth (assistants signed in) until Stripe says the trial is over", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const trialEnd = Math.floor((Date.now() + 5 * D) / 1000);
    const sub = (status: string, n: string) =>
      event(`evt_${RUN}_t${n}`, "customer.subscription.updated", {
        id: `sub_${RUN}_t`,
        customer: `cus_${RUN}_t`,
        status,
        trial_end: trialEnd,
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "mastore_starter_monthly" } }] },
      });
    await processStripeEvent(sub("trialing", "1"));
    expect(await tokenGen(ws)).toBe(0);
    await processStripeEvent(sub("active", "2"));
    expect(await tokenGen(ws)).toBe(1);
  });

  it("the hourly pass applies the chosen plan once the trial end passes, once", async () => {
    const ws = await createWorkspaceFor(await createUser());
    await sql`update public.workspaces
      set stripe_subscription_id = ${`sub_${RUN}_h`}, plan = 'starter', billing_status = 'trialing',
          trial_ends_at = now() - interval '1 hour'
      where id = ${ws}`;
    await applyPlansAfterTrial(new Date());
    expect(await tokenGen(ws)).toBe(1);
    await applyPlansAfterTrial(new Date());
    expect(await tokenGen(ws)).toBe(1);
  });
});

describe("downgrade seats", () => {
  it("removes the newest members and cancels open invites beyond the seats", async () => {
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    const older = await createUser();
    const newer = await createUser();
    await sql`insert into public.workspace_members (workspace_id, user_id, role, created_at) values
      (${ws}, ${older}, 'member', now() - interval '2 days'), (${ws}, ${newer}, 'member', now() - interval '1 day')`;
    await upsertInvite({ workspaceId: ws, email: `inv-${RUN}@example.com`, invitedBy: owner });
    await processStripeEvent(
      event(`evt_${RUN}_s1`, "customer.subscription.updated", {
        id: `sub_${RUN}_s`,
        customer: `cus_${RUN}_s`,
        status: "active",
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "mastore_growth_monthly" } }] },
      }),
    );
    const members = await sql<{ user_id: string }[]>`
      select user_id from public.workspace_members where workspace_id = ${ws}`;
    expect(members.map((m) => m.user_id)).toEqual([owner]);
    const open = await sql`
      select 1 from public.workspace_invites where workspace_id = ${ws} and revoked_at is null`;
    expect(open.length).toBe(0);
  });
});

describe("closing a workspace", () => {
  it("does nothing before 30 days, then disconnects every marketplace and marks the workspace deleted", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    await sql`update public.channel_accounts set credentials_ciphertext = '\\x01', credentials_key_id = 'k1'
      where workspace_id = ${ws}`;
    const asked = new Date();
    await requestClosure(ws, asked);
    await runClosures(new Date(asked.getTime() + 29 * D));
    const [open] = await sql<{ deleted_at: Date | null }[]>`select deleted_at from public.workspaces where id = ${ws}`;
    expect(open?.deleted_at).toBeNull();

    await runClosures(new Date(asked.getTime() + 30 * D + 1000));
    const [closed] = await sql<
      { deleted_at: Date | null }[]
    >`select deleted_at from public.workspaces where id = ${ws}`;
    expect(closed?.deleted_at).not.toBeNull();
    const accounts = await sql<{ status: string; credentials_ciphertext: Buffer | null }[]>`
      select status, credentials_ciphertext from public.channel_accounts where workspace_id = ${ws}`;
    expect(accounts).toHaveLength(Object.keys(f.accounts).length);
    for (const a of accounts) {
      expect(a.status).toBe("disconnected");
      expect(a.credentials_ciphertext).toBeNull();
    }
  });
});

describe("data export", () => {
  it("returns only the caller's workspace rows, with stock and sales lines", async () => {
    const mine = await createWorkspaceFor(await createUser());
    const theirs = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(mine, "stocked", ["ebay"]);
    await createListedProduct(theirs, "stocked", ["ebay"]);
    const products = await exportProducts(mine);
    expect(products).toHaveLength(1);
    expect(products[0]?.product_id).toBe(f.productId);
    expect(products[0]?.price_minor.toString()).toBe("2500");
    expect(await exportSales(mine, new Date(Date.now() - 365 * D))).toEqual([]);
  });
});
