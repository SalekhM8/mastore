import type Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getWorkspaceBilling } from "@/db/billing";
import { claimEmail, recordFeedback, releaseEmail } from "@/db/lifecycle";
import { ordersThisMonth } from "@/db/usage";
import { processStripeEvent } from "@/jobs/billing";
import { asUser, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** Plans against real Postgres: the lockdown, Stripe → plan, seat enforcement, order counting, email claims. */

const RUN = Math.random().toString(36).slice(2, 8);
const NOW = new Date();
let owner: string;
let ws: string;

function event(id: string, type: string, object: Record<string, unknown>): Stripe.Event {
  return { id, type, data: { object }, created: 0, object: "event" } as unknown as Stripe.Event;
}

beforeAll(async () => {
  owner = await createUser();
  ws = await createWorkspaceFor(owner);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await sql.end();
});

describe("workspace lockdown", () => {
  it("an owner can rename the workspace but cannot touch billing or flags through the Data API", async () => {
    await asUser(owner, (tx) => tx`update public.workspaces set name = 'Renamed' where id = ${ws}`);
    const [r] = await sql<{ name: string }[]>`select name from public.workspaces where id = ${ws}`;
    expect(r?.name).toBe("Renamed");
    await expect(
      asUser(owner, (tx) => tx`update public.workspaces set billing_status = 'active' where id = ${ws}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        owner,
        (tx) => tx`update public.workspaces set feature_flags = '{"billing_exempt":true}' where id = ${ws}`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(asUser(owner, (tx) => tx`update public.workspaces set plan = 'pro' where id = ${ws}`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it("an owner cannot add members directly; invites go through the server", async () => {
    const other = await createUser();
    await expect(
      asUser(
        owner,
        (tx) =>
          tx`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${other}, 'member')`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("new workspaces start on Growth with no interval", async () => {
    const row = await getWorkspaceBilling(ws);
    expect(row?.plan).toBe("growth");
    expect(row?.billing_interval).toBeNull();
  });
});

describe("Stripe sets the plan", () => {
  it("a subscription on the Starter monthly price makes the workspace Starter, monthly", async () => {
    await processStripeEvent(
      event(`evt_${RUN}_p1`, "customer.subscription.created", {
        id: `sub_${RUN}`,
        customer: `cus_${RUN}`,
        status: "trialing",
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "mastore_starter_monthly" } }] },
      }),
    );
    const row = await getWorkspaceBilling(ws);
    expect(row?.plan).toBe("starter");
    expect(row?.billing_interval).toBe("month");
  });

  it("moving to Pro yearly updates both; an unknown price leaves the plan alone", async () => {
    await processStripeEvent(
      event(`evt_${RUN}_p2`, "customer.subscription.updated", {
        id: `sub_${RUN}`,
        customer: `cus_${RUN}`,
        status: "active",
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "mastore_pro_yearly" } }] },
      }),
    );
    expect((await getWorkspaceBilling(ws))?.plan).toBe("pro");
    await processStripeEvent(
      event(`evt_${RUN}_p3`, "customer.subscription.updated", {
        id: `sub_${RUN}`,
        customer: `cus_${RUN}`,
        status: "active",
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "something_else" } }] },
      }),
    );
    const row = await getWorkspaceBilling(ws);
    expect(row?.plan).toBe("pro");
    expect(row?.billing_interval).toBe("year");
  });

  it("dropping from Pro to Growth removes members beyond 1 seat, newest first, never the owner", async () => {
    const a = await createUser();
    const b = await createUser();
    await sql`insert into public.workspace_members (workspace_id, user_id, role, created_at) values
      (${ws}, ${a}, 'member', now() - interval '2 days'), (${ws}, ${b}, 'member', now() - interval '1 day')`;
    await processStripeEvent(
      event(`evt_${RUN}_p4`, "customer.subscription.updated", {
        id: `sub_${RUN}`,
        customer: `cus_${RUN}`,
        status: "active",
        metadata: { workspace_id: ws },
        items: { data: [{ price: { lookup_key: "mastore_growth_monthly" } }] },
      }),
    );
    const members = await sql<{ user_id: string; role: string }[]>`
      select user_id, role from public.workspace_members where workspace_id = ${ws}`;
    expect(members).toEqual([{ user_id: owner, role: "owner" }]);
  });
});

describe("orders this month", () => {
  it("counts distinct marketplace orders with a sale, not units or lines", async () => {
    const w = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(w, "stocked", ["ebay", "etsy"]);
    const ebay = f.accounts.ebay as string;
    const etsy = f.accounts.etsy as string;
    await sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'restock', 20, ${`r-${RUN}`}, 'test', null, null, now(), '{}'::jsonb)`;
    const sale = (acc: string, order: string, line: string) =>
      sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'sale', -1, ${`s-${RUN}-${acc}-${order}-${line}`}, 'test', ${acc}, null, now(),
        ${sql.json({ external_order_id: order, external_line_id: line })})`;
    await sale(ebay, "A", "1");
    await sale(ebay, "A", "2");
    await sale(ebay, "B", "1");
    await sale(etsy, "A", "1");
    expect(await ordersThisMonth(w, NOW)).toBe(3);
  });
});

describe("lifecycle emails and answers", () => {
  it("an email can be claimed once, and released to retry", async () => {
    expect(await claimEmail(ws, `test_${RUN}`)).toBe(true);
    expect(await claimEmail(ws, `test_${RUN}`)).toBe(false);
    await releaseEmail(ws, `test_${RUN}`);
    expect(await claimEmail(ws, `test_${RUN}`)).toBe(true);
  });

  it("a second answer to the same question replaces the first", async () => {
    await recordFeedback({ workspaceId: ws, question: "exit", askedAt: "trial_ended", answer: "price", userId: null });
    await recordFeedback({ workspaceId: ws, question: "exit", askedAt: "trial_ended", answer: "bug", userId: owner });
    const rows = await sql<{ answer: string; user_id: string | null }[]>`
      select answer, user_id from public.feedback_answers where workspace_id = ${ws}`;
    expect(rows).toEqual([{ answer: "bug", user_id: owner }]);
  });
});
