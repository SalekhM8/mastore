import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { notification } from "@/domain/notifications";
import { notifyWorkspace } from "@/lib/push/notify";
import { createUser, createWorkspaceFor, sql } from "./setup";

vi.mock("@/lib/stripe", () => ({ billingConfigured: () => false }));
vi.mock("@supabase/supabase-js", () => ({
  isAuthRetryableFetchError: () => false,
  createClient: () => ({
    auth: {
      getClaims: async (token: string) =>
        token.startsWith("user:")
          ? { data: { claims: { sub: token.slice(5), email: null } }, error: null }
          : { data: null, error: new Error("invalid JWT") },
    },
  }),
}));

afterAll(async () => {
  await sql.end();
});
afterEach(() => vi.unstubAllGlobals());

/** Expo's push service, faked: records what was sent, says "gone" for tokens ending -gone. */
function fakeExpo() {
  const sent: { to: string; title: string }[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const msgs = JSON.parse(init.body) as { to: string; title: string }[];
    sent.push(...msgs);
    return new Response(
      JSON.stringify({
        data: msgs.map((m) =>
          m.to.includes("-gone") ? { status: "error", details: { error: "DeviceNotRegistered" } } : { status: "ok" },
        ),
      }),
      { status: 200 },
    );
  });
  return sent;
}

async function phone(ws: string, user: string, token: string) {
  await sql`insert into public.app_devices (workspace_id, user_id, token, platform) values (${ws}, ${user}, ${token}, 'ios')`;
}

const NOON = new Date("2026-10-22T11:00:00Z");
const MIDNIGHT = new Date("2026-10-22T23:30:00Z");
const sale = notification.sale({ marketplace: "eBay", quantity: 1, title: "Mug", left: 3, productId: null });

describe("sending phone notifications", () => {
  it("goes to members' phones only, skips a kind turned off, and honours quiet hours except for the urgent", async () => {
    const owner = await createUser();
    const member = await createUser();
    const stranger = await createUser();
    const ws = await createWorkspaceFor(owner);
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
    const t = randomUUID();
    await phone(ws, owner, `ExponentPushToken[owner-${t}]`);
    await phone(ws, member, `ExponentPushToken[member-${t}]`);
    // A phone of someone no longer in the workspace.
    await phone(ws, stranger, `ExponentPushToken[stranger-${t}]`);
    await sql`insert into public.app_notification_settings (workspace_id, user_id, off) values (${ws}, ${member}, '{sale}')`;

    const sent = fakeExpo();
    expect(await notifyWorkspace(ws, sale, NOON)).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([`ExponentPushToken[owner-${t}]`]);

    sent.length = 0;
    expect(await notifyWorkspace(ws, sale, MIDNIGHT)).toBe(0);
    const urgent = notification.oversell({ marketplace: "eBay", title: "Mug" });
    expect(await notifyWorkspace(ws, urgent, MIDNIGHT)).toBe(2);
    expect(sent.map((m) => m.to).sort()).toEqual([`ExponentPushToken[member-${t}]`, `ExponentPushToken[owner-${t}]`]);
  });

  it("forgets a phone the push service no longer knows, and never fails the caller", async () => {
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    await phone(ws, owner, `ExponentPushToken[x-${randomUUID()}-gone]`);
    fakeExpo();
    expect(await notifyWorkspace(ws, sale, NOON)).toBe(0);
    expect(await sql`select 1 from public.app_devices where workspace_id = ${ws}`).toHaveLength(0);
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    await phone(ws, owner, `ExponentPushToken[y-${randomUUID()}]`);
    await expect(notifyWorkspace(ws, sale, NOON)).resolves.toBe(0);
  });
});

describe("the app's notification settings and phones", () => {
  it("registers a phone for the workspace shown, keeps each user's settings apart, and forgets it at sign-out", async () => {
    const { POST: devicesPOST } = await import("@/app/api/app/v1/devices/route");
    const { POST: removePOST } = await import("@/app/api/app/v1/devices/remove/route");
    const { GET: settingsGET, POST: settingsPOST } = await import("@/app/api/app/v1/notifications/route");
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    const req = (path: string, body?: unknown) =>
      new Request(`https://mastorehq.com/api/app/v1/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer user:${owner}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const p = { params: Promise.resolve({}) };
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, "")}]`;
    expect((await devicesPOST(req("devices", { token: "nope", platform: "ios" }), p)).status).toBe(400);
    expect((await devicesPOST(req("devices", { token, platform: "ios" }), p)).status).toBe(200);
    expect((await devicesPOST(req("devices", { token, platform: "ios" }), p)).status).toBe(200);
    expect(await sql`select 1 from public.app_devices where workspace_id = ${ws}`).toHaveLength(1);

    const before = (await (await settingsGET(req("notifications"), p)).json()) as {
      kinds: { kind: string; on: boolean }[];
    };
    expect(before.kinds.every((k) => k.on)).toBe(true);
    expect(
      (await settingsPOST(req("notifications", { off: ["nonsense"], quiet: true, quietStart: 22, quietEnd: 7 }), p))
        .status,
    ).toBe(400);
    await settingsPOST(req("notifications", { off: ["sale"], quiet: false, quietStart: 21, quietEnd: 6 }), p);
    const after = (await (await settingsGET(req("notifications"), p)).json()) as {
      kinds: { kind: string; on: boolean }[];
      quiet: boolean;
      quietStart: number;
    };
    expect(after.kinds.find((k) => k.kind === "sale")?.on).toBe(false);
    expect(after).toMatchObject({ quiet: false, quietStart: 21 });

    await removePOST(req("devices/remove", { token }), p);
    expect(await sql`select 1 from public.app_devices where workspace_id = ${ws}`).toHaveLength(0);
  });

  it("a phone follows the workspace shown and the person signed in, never collecting old ones", async () => {
    const { registerDevice } = await import("@/db/app-devices");
    const a = await createUser();
    const b = await createUser();
    const wsA = await createWorkspaceFor(a);
    const wsA2 = await createWorkspaceFor(a);
    const wsB = await createWorkspaceFor(b);
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, "")}]`;
    await registerDevice({ workspaceId: wsA, userId: a, token, platform: "ios" });
    await registerDevice({ workspaceId: wsA2, userId: a, token, platform: "ios" });
    expect(await sql`select workspace_id from public.app_devices where token = ${token}`).toEqual([
      { workspace_id: wsA2 },
    ]);
    // Someone else signs in on the same phone.
    await registerDevice({ workspaceId: wsB, userId: b, token, platform: "ios" });
    expect(await sql`select user_id, workspace_id from public.app_devices where token = ${token}`).toEqual([
      { user_id: b, workspace_id: wsB },
    ]);
  });
});
