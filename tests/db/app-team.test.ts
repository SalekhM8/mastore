import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as cancelPOST } from "@/app/api/app/v1/account/cancel-closure/route";
import { POST as closePOST } from "@/app/api/app/v1/account/close/route";
import { GET as exportGET } from "@/app/api/app/v1/account/export/route";
import { POST as leavePOST } from "@/app/api/app/v1/account/leave/route";
import { GET as accountGET } from "@/app/api/app/v1/account/route";
import { POST as weeklyPOST } from "@/app/api/app/v1/account/weekly/route";
import { POST as invitePOST } from "@/app/api/app/v1/team/invite/route";
import { POST as cancelInvitePOST } from "@/app/api/app/v1/team/invites/[id]/cancel/route";
import { POST as removePOST } from "@/app/api/app/v1/team/members/[userId]/remove/route";
import { POST as renamePOST } from "@/app/api/app/v1/team/rename/route";
import { GET as teamGET } from "@/app/api/app/v1/team/route";
import type { AccountResponse, TeamResponse } from "@/contract/app-v1";
import { createUser, createWorkspaceFor, sql } from "./setup";

vi.mock("@/lib/stripe", () => ({ billingConfigured: () => true, stripe: () => null }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => ({ ok: true }) }));
vi.mock("@supabase/supabase-js", () => ({
  isAuthRetryableFetchError: () => false,
  createClient: () => ({
    auth: {
      getClaims: async (token: string) =>
        token.startsWith("user:")
          ? { data: { claims: { sub: token.slice(5), email: `${token.slice(5)}@test.local` } }, error: null }
          : { data: null, error: new Error("invalid JWT") },
    },
  }),
}));

afterAll(async () => {
  await sql.end();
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

async function team(plan: "starter" | "pro") {
  const owner = await createUser();
  const member = await createUser();
  const ws = await createWorkspaceFor(owner);
  await sql`update public.workspaces set billing_status = 'active', plan = ${plan},
    stripe_subscription_id = ${`sub_${randomUUID()}`}, feature_flags = '{}'::jsonb where id = ${ws}`;
  await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
  return { owner, member, ws };
}

const PLAN_WORDS = /starter|growth|\bpro\b|plan|upgrade|subscri|stripe|£/i;

describe("Team", () => {
  it("shows seats as counts where inviting is open, never a plan; owner-only actions refuse members", async () => {
    const { owner, member } = await team("pro");
    const t = (await (await teamGET(get(owner, "team"), params({}))).json()) as TeamResponse;
    expect(t).toMatchObject({ isOwner: true, canInvite: true, seats: { used: 2 } });
    expect(t.members.find((m) => m.you)?.owner).toBe(true);
    expect(JSON.stringify(t)).not.toMatch(PLAN_WORDS);
    const sent = await invitePOST(post(owner, "team/invite", { email: "Helper@Shop.co.uk" }), params({}));
    expect((await sent.json()).notice).toBe("Invite sent to helper@shop.co.uk. The link works for 7 days.");
    expect((await invitePOST(post(member, "team/invite", { email: "x@y.z" }), params({}))).status).toBe(403);
    expect((await renamePOST(post(member, "team/rename", { name: "Mine" }), params({}))).status).toBe(403);
    const renamed = await renamePOST(post(owner, "team/rename", { name: "Noor Home" }), params({}));
    expect((await renamed.json()).notice).toBe("The workspace is now called Noor Home.");
  });

  it("where inviting isn't open, says so without naming a plan", async () => {
    const { owner } = await team("starter");
    const t = (await (await teamGET(get(owner, "team"), params({}))).json()) as TeamResponse;
    expect(t).toMatchObject({ canInvite: false, seats: null });
    const r = await invitePOST(post(owner, "team/invite", { email: "a@b.co" }), params({}));
    const msg = (await r.json()).error.message as string;
    expect(msg).toBe("Inviting isn't open for this workspace.");
    expect(msg).not.toMatch(PLAN_WORDS);
  });

  it("removing needs confirming, never removes oneself, and ends the member's access", async () => {
    const { owner, member, ws } = await team("pro");
    expect(
      (await removePOST(post(owner, `team/members/${member}/remove`, {}), params({ userId: member }))).status,
    ).toBe(400);
    const self = await removePOST(
      post(owner, `team/members/${owner}/remove`, { confirm: true }),
      params({ userId: owner }),
    );
    expect((await self.json()).error.message).toBe("You can't remove yourself.");
    const r = await removePOST(
      post(owner, `team/members/${member}/remove`, { confirm: true }),
      params({ userId: member }),
    );
    expect(r.status).toBe(200);
    expect(
      await sql`select 1 from public.workspace_members where workspace_id = ${ws} and user_id = ${member}`,
    ).toHaveLength(0);
  });
});

describe("Account", () => {
  it("says nothing about subscriptions; the weekly email and closing are the owner's", async () => {
    const { owner, member } = await team("pro");
    const a = (await (await accountGET(get(owner, "account"), params({}))).json()) as AccountResponse;
    expect(a).toMatchObject({ isOwner: true, weeklyEmail: true, closesOn: null, closureDays: 30 });
    expect(JSON.stringify(a)).not.toMatch(PLAN_WORDS);
    expect((await weeklyPOST(post(member, "account/weekly", { on: false }), params({}))).status).toBe(403);
    expect((await (await weeklyPOST(post(owner, "account/weekly", { on: false }), params({}))).json()).notice).toBe(
      "Weekly sales email turned off.",
    );
    expect((await closePOST(post(member, "account/close", { confirm: "x" }), params({}))).status).toBe(403);
    const wrong = await closePOST(post(owner, "account/close", { confirm: "nope" }), params({}));
    expect((await wrong.json()).error.message).toBe("Type the workspace name exactly to confirm.");
    const name = (
      await sql<
        { name: string }[]
      >`select w.name from public.workspaces w join public.workspace_members m on m.workspace_id = w.id where m.user_id = ${owner}`
    )[0]?.name;
    const closed = await closePOST(post(owner, "account/close", { confirm: name }), params({}));
    expect((await closed.json()).notice).toBe("Closure requested. We have emailed you the date.");
    const after = (await (await accountGET(get(owner, "account"), params({}))).json()) as AccountResponse;
    expect(after.closesOn).toMatch(/^[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+$/);
    const cancelled = await cancelPOST(post(owner, "account/cancel-closure"), params({}));
    expect((await cancelled.json()).notice).toBe("Closure cancelled. Your workspace stays open.");
  });

  it("a member can leave; the owner can't", async () => {
    const { owner, member } = await team("pro");
    expect((await (await leavePOST(post(owner, "account/leave"), params({}))).json()).error.message).toBe(
      "The owner cannot leave. Close the workspace instead.",
    );
    expect((await leavePOST(post(member, "account/leave"), params({}))).status).toBe(200);
  });

  it("exports CSV for the owner only", async () => {
    const { owner, member } = await team("pro");
    const res = await exportGET(get(owner, "account/export?file=products"), params({}));
    expect(res.headers.get("content-type")).toMatch(/^text\/csv/);
    expect((await res.text()).split(/\r?\n/)[0]).toBe("product_id,title,status,sku,barcode,price_gbp,cost_gbp,stock");
    expect((await exportGET(get(member, "account/export?file=products"), params({}))).status).toBe(403);
    expect((await exportGET(get(owner, "account/export?file=passwords"), params({}))).status).toBe(400);
  });

  it("cancelling a closure that leaves the workspace unusable says only that", async () => {
    const { owner, ws } = await team("pro");
    // A trial that ran out during the closure: nothing running, so cancelling leaves it locked.
    await sql`update public.workspaces set billing_status = 'trialing', stripe_subscription_id = null,
      trial_ends_at = now() - interval '1 day',
      settings = settings || jsonb_build_object('closure_requested_at', now()::text) where id = ${ws}`;
    const r = await cancelPOST(post(owner, "account/cancel-closure"), params({}));
    const msg = (await r.json()).notice as string;
    expect(msg).toBe("Closure cancelled. This workspace can't be used in the app right now.");
    expect(msg).not.toMatch(PLAN_WORDS);
  });
});

describe("Team, the owner's alone", () => {
  it("members can't cancel invites or remove anyone, and no one can touch another workspace's", async () => {
    const { owner, member, ws } = await team("pro");
    await invitePOST(post(owner, "team/invite", { email: "a@b.co" }), params({}));
    const [inv] = await sql<{ id: string }[]>`select id from public.workspace_invites where workspace_id = ${ws}`;
    expect((await cancelInvitePOST(post(member, `team/invites/${inv.id}/cancel`), params({ id: inv.id }))).status).toBe(
      403,
    );
    expect(
      (await removePOST(post(member, `team/members/${owner}/remove`, { confirm: true }), params({ userId: owner })))
        .status,
    ).toBe(403);
    const other = await team("pro");
    const theirs = await cancelInvitePOST(post(other.owner, `team/invites/${inv.id}/cancel`), params({ id: inv.id }));
    expect((await theirs.json()).error.message).toBe("That invite was already used or cancelled.");
    const notTheirs = await removePOST(
      post(other.owner, `team/members/${member}/remove`, { confirm: true }),
      params({ userId: member }),
    );
    expect((await notTheirs.json()).error.message).toBe("That person is not a member.");
    expect(
      await sql`select 1 from public.workspace_members where workspace_id = ${ws} and user_id = ${member}`,
    ).toHaveLength(1);
    const junk = await removePOST(
      post(owner, "team/members/x/remove", { confirm: true }),
      params({ userId: "-".repeat(36) }),
    );
    expect((await junk.json()).error.message).toBe("That person is not a member.");
  });
});
