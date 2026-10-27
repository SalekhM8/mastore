import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as homeGET } from "@/app/api/app/v1/home/route";
import { GET as sessionGET } from "@/app/api/app/v1/session/route";
import { appContextFor, appJson, appPreflight, appRoute, WORKSPACE_HEADER } from "@/lib/app-api/context";
import { createUser, createWorkspaceFor, sql } from "./setup";

const billing = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/stripe", () => ({ billingConfigured: () => billing.configured }));

// The token check itself is Supabase's (tests/unit/app-token.test.ts runs the real one). Here a token
// is "user:<id>", "blip" (the Auth server could not be reached) or "throw" (auth-js throws).
vi.mock("@supabase/supabase-js", () => {
  class AuthRetryableFetchError extends Error {}
  return {
    isAuthRetryableFetchError: (e: unknown) => e instanceof AuthRetryableFetchError,
    createClient: () => ({
      auth: {
        getClaims: async (token: string) => {
          if (token === "throw") throw new Error("Invalid JWT algorithm");
          if (token === "blip") return { data: null, error: new AuthRetryableFetchError("fetch failed") };
          return token.startsWith("user:")
            ? { data: { claims: { sub: token.slice(5), email: "seller@example.com" } }, error: null }
            : { data: null, error: new Error("invalid JWT") };
        },
      },
    }),
  };
});

afterAll(async () => {
  await sql.end();
});

beforeEach(() => {
  billing.configured = true;
});

async function lockedTrial(workspaceId: string): Promise<void> {
  await sql`
    update public.workspaces
    set billing_status = 'trialing', trial_ends_at = now() - interval '1 day', stripe_subscription_id = null,
        feature_flags = '{}'::jsonb
    where id = ${workspaceId}`;
}

async function paidGrowth(workspaceId: string): Promise<void> {
  await sql`
    update public.workspaces
    set billing_status = 'active', plan = 'growth', stripe_subscription_id = ${`sub_${randomUUID()}`},
        feature_flags = '{}'::jsonb
    where id = ${workspaceId}`;
}

describe("app request context", () => {
  it("owner of their own workspace, features without plan names", async () => {
    const me = await createUser();
    const ws = await createWorkspaceFor(me);
    await paidGrowth(ws);
    const ctx = await appContextFor({ id: me, email: null }, null);
    expect(ctx).toMatchObject({ workspace: { id: ws }, role: "owner", locked: false });
    expect(ctx?.features).toEqual(["dashboard", "assistants"]);
    // Billing state rides along for the server's own use (seats, closing); none of it is sent to the app.
    const { billing: _billing, exempt: _exempt, ...sent } = ctx ?? ({} as NonNullable<typeof ctx>);
    expect(JSON.stringify(sent)).not.toMatch(/growth|starter|pro"|price|trial/i);
  });

  it("a member is a member, and the chosen workspace only counts if they belong to it", async () => {
    const owner = await createUser();
    const me = await createUser();
    const stranger = await createUser();
    const mine = await createWorkspaceFor(me);
    const theirs = await createWorkspaceFor(owner);
    const notMine = await createWorkspaceFor(stranger);
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${theirs}, ${me}, 'member')`;

    const chosen = await appContextFor({ id: me, email: null }, theirs);
    expect(chosen).toMatchObject({ workspace: { id: theirs }, role: "member" });
    expect(chosen?.workspaces.map((w) => w.id)).toEqual([mine, theirs]);

    // Someone else's workspace id falls back to the user's own first workspace.
    const forged = await appContextFor({ id: me, email: null }, notMine);
    expect(forged?.workspace.id).toBe(mine);
    expect(forged?.workspaces.map((w) => w.id)).not.toContain(notMine);
  });

  it("a locked workspace is locked and shows no features; without billing set up nothing locks", async () => {
    const me = await createUser();
    const ws = await createWorkspaceFor(me);
    await lockedTrial(ws);
    expect(await appContextFor({ id: me, email: null }, null)).toMatchObject({ locked: true, features: [] });
    billing.configured = false;
    expect((await appContextFor({ id: me, email: null }, null))?.locked).toBe(false);
  });

  it("no workspace is null", async () => {
    expect(await appContextFor({ id: await createUser(), email: null }, null)).toBeNull();
  });
});

describe("app routes", () => {
  const params = { params: Promise.resolve({}) };
  const ok = appRoute(async (_req, ctx) => appJson({ ws: ctx.workspace.id }));
  const ownerOnly = appRoute(async () => appJson({ done: true }), { owner: true });
  const lockedOk = appRoute(async (_req, ctx) => appJson({ locked: ctx.locked }), { allowLocked: true });

  function req(token: string | null, workspace?: string): Request {
    const headers = new Headers();
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (workspace) headers.set(WORKSPACE_HEADER, workspace);
    return new Request("http://localhost/api/app/v1/x", { headers });
  }

  async function code(res: Response): Promise<string | undefined> {
    return ((await res.json()) as { error?: { code: string } }).error?.code;
  }

  it("refuses a missing or bad token, and is never cached", async () => {
    const none = await ok(req(null), params);
    expect(none.status).toBe(401);
    expect(none.headers.get("cache-control")).toBe("private, no-store");
    expect(await code(none)).toBe("unauthenticated");
    expect((await ok(req("not-a-token"), params)).status).toBe(401);
  });

  it("owner-only routes refuse members; member routes serve them", async () => {
    const owner = await createUser();
    const member = await createUser();
    const ws = await createWorkspaceFor(owner);
    await paidGrowth(ws);
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;

    const refused = await ownerOnly(req(`user:${member}`), params);
    expect(refused.status).toBe(403);
    expect(await code(refused)).toBe("owner_only");
    expect((await ownerOnly(req(`user:${owner}`), params)).status).toBe(200);
    expect(await (await ok(req(`user:${member}`, ws), params)).json()).toEqual({ ws });
  });

  it("a locked workspace is refused everywhere except the routes that serve the locked screen", async () => {
    const me = await createUser();
    const ws = await createWorkspaceFor(me);
    await lockedTrial(ws);
    const refused = await ok(req(`user:${me}`), params);
    expect(refused.status).toBe(403);
    expect(await code(refused)).toBe("locked");
    expect(await (await lockedOk(req(`user:${me}`), params)).json()).toEqual({ locked: true });
  });

  it("a token that could not be checked is 'unavailable', never a sign-out; a token auth-js chokes on is refused", async () => {
    const blip = await ok(req("blip"), params);
    expect(blip.status).toBe(503);
    expect(await code(blip)).toBe("unavailable");
    expect(await code(await ok(req("throw"), params))).toBe("unauthenticated");
  });

  it("someone else's workspace id in the header serves the user's own workspace", async () => {
    const me = await createUser();
    const mine = await createWorkspaceFor(me);
    const notMine = await createWorkspaceFor(await createUser());
    expect(await (await ok(req(`user:${me}`, notMine), params)).json()).toEqual({ ws: mine });
  });

  it("a handler that throws still answers in the app's shape, uncached", async () => {
    const me = await createUser();
    await createWorkspaceFor(me);
    const broken = appRoute(async () => {
      throw new Error("database down");
    });
    const res = await broken(req(`user:${me}`), params);
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await code(res)).toBe("server");
  });

  it("the session endpoint answers locked workspaces too, with features and no plan", async () => {
    const me = await createUser();
    const ws = await createWorkspaceFor(me);
    await paidGrowth(ws);
    const body = await (await sessionGET(req(`user:${me}`), params)).json();
    expect(body).toMatchObject({
      workspace: { id: ws },
      role: "owner",
      locked: false,
      features: ["dashboard", "assistants"],
    });
    // What the app receives: no billing state, no exemption flag, no plan words.
    expect(Object.keys(body).sort()).toEqual([
      "features",
      "locked",
      "ownerEmail",
      "role",
      "user",
      "workspace",
      "workspaces",
    ]);
    expect(body.ownerEmail).toBeNull();
    const member = await createUser();
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
    const asMember = await (await sessionGET(req(`user:${member}`, ws), params)).json();
    expect(asMember.ownerEmail).toBe(`${me}@test.local`);
    expect(JSON.stringify(body)).not.toMatch(/growth|starter|pro"|price|trial|billing|exempt|sub_/i);
    await lockedTrial(ws);
    expect(await (await sessionGET(req(`user:${me}`), params)).json()).toMatchObject({ locked: true, features: [] });
  });

  it("Home serves members as well as owners, each only their own workspace", async () => {
    const owner = await createUser();
    const member = await createUser();
    const ws = await createWorkspaceFor(owner);
    await paidGrowth(ws);
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
    for (const who of [owner, member]) {
      const res = await homeGET(req(`user:${who}`), params);
      expect(res.status).toBe(200);
      expect(await res.json()).toHaveProperty("stats");
    }
    expect((await homeGET(req(null), params)).status).toBe(401);
  });

  it("a user with no workspace is told so", async () => {
    const res = await ok(req(`user:${await createUser()}`), params);
    expect(await code(res)).toBe("no_workspace");
  });
});

describe("the browser preview", () => {
  it("is allowed from the preview origin only", async () => {
    const route = appRoute(async () => appJson({}));
    const from = (origin: string) =>
      route(new Request("http://localhost/x", { headers: { origin } }), { params: Promise.resolve({}) });
    expect((await from("http://localhost:8081")).headers.get("access-control-allow-origin")).toBe(
      "http://localhost:8081",
    );
    expect((await from("https://evil.example")).headers.get("access-control-allow-origin")).toBeNull();
    const pre = appPreflight(
      new Request("http://localhost/x", { method: "OPTIONS", headers: { origin: "https://evil.example" } }),
    );
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
  });
});
