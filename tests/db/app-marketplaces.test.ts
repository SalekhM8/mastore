import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as importCheckGET, POST as importCheckPOST } from "@/app/api/app/v1/import-check/route";
import { POST as disconnectPOST } from "@/app/api/app/v1/marketplaces/[id]/disconnect/route";
import { GET as settingsGET, POST as settingsPOST } from "@/app/api/app/v1/marketplaces/[id]/settings/route";
import { POST as syncPOST } from "@/app/api/app/v1/marketplaces/[id]/sync/route";
import { POST as finishPOST } from "@/app/api/app/v1/marketplaces/connect/finish/route";
import { POST as connectPOST } from "@/app/api/app/v1/marketplaces/connect/route";
import { GET as marketplacesGET } from "@/app/api/app/v1/marketplaces/route";
import { GET as callbackGET } from "@/app/connect/[channel]/callback/route";
import { GET as startGET } from "@/app/connect/[channel]/start/route";
import type { ChannelConnector } from "@/connectors/contract";
import { FakeConnector } from "@/connectors/fake";
import { normaliseStore } from "@/connectors/woocommerce/config";
import type { MarketplacesResponse, ShopSettingsResponse } from "@/contract/app-v1";
import { claimPendingConnection, findPendingConnection } from "@/db/channel-accounts";
import { setConnector } from "@/jobs/connectors";
import { challengeOf, createConnectTicket } from "@/lib/app-connect";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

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
// The web session is never used by the app's connect: any call to it is a failure of the test.
vi.mock("@/lib/workspace", () => ({
  requireOwner: async () => {
    throw new Error("web session used");
  },
  requireWorkspace: async () => {
    throw new Error("web session used");
  },
}));

/** A marketplace that signs in with OAuth, for the connect round trip. */
function oauthFake(): ChannelConnector {
  const fake = new FakeConnector();
  return Object.assign(fake, {
    buildAuthorizeUrl(input: { state: string; redirectUri: string }) {
      const u = new URL("https://marketplace.example/authorize");
      u.searchParams.set("state", input.state);
      u.searchParams.set("redirect_uri", input.redirectUri);
      return u;
    },
    async exchangeAuthCode() {
      return { kind: "ok" as const, value: { accessToken: `tok-${randomUUID()}`, scopes: [] } };
    },
  }) as unknown as ChannelConnector;
}

// Nothing runs for real: the import a new connection starts is not under test here.
vi.mock("@/jobs/import", async (actual) => ({
  ...(await actual<typeof import("@/jobs/import")>()),
  requestImport: vi.fn(async () => "queued" as const),
}));

afterAll(async () => {
  await sql.end();
});
beforeEach(() => {
  setConnector("storefront", oauthFake());
});
afterEach(() => setConnector("storefront", null));

const get = (user: string, path: string) =>
  new Request(`https://mastorehq.com/api/app/v1/${path}`, { headers: { authorization: `Bearer user:${user}` } });
const post = (user: string, path: string, body?: unknown) =>
  new Request(`https://mastorehq.com/api/app/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer user:${user}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = <P>(p: P) => ({ params: Promise.resolve(p) });

async function team() {
  const owner = await createUser();
  const member = await createUser();
  const ws = await createWorkspaceFor(owner);
  await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
  return { owner, member, ws };
}

describe("Marketplaces", () => {
  it("lists shops as the web does; only the owner sees what can be connected", async () => {
    const { owner, member, ws } = await team();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    await sql`update public.channel_accounts set status = 'auth_revoked', account_settings = ${sql.json({
      health: {
        checked_at: new Date().toISOString(),
        ok: false,
        failed: [{ check: "orders", label: "read your orders", message: "Sign-in expired" }],
      },
      import: { state: "done", seen: 3, created: 2, linked: 1, finished_at: new Date().toISOString() },
    })} where id = ${f.accounts.ebay}`;
    const mine = (await (await marketplacesGET(get(owner, "marketplaces"), params({}))).json()) as MarketplacesResponse;
    expect(mine.isOwner).toBe(true);
    expect(mine.accounts[0]).toMatchObject({
      channelName: "eBay",
      status: { label: "Reconnect needed", tone: "bad" },
      reconnect: true,
      problems: ["Can't read your orders: Sign-in expired"],
      importedBefore: true,
    });
    expect(mine.accounts[0]?.importText).toMatch(/^Imported 3 listings on .+: 2 new products, 1 already in Mastore$/);
    expect(mine.connect.map((c) => c.channel)).toEqual(expect.arrayContaining(["ebay", "amazon", "etsy"]));
    const theirs = (await (
      await marketplacesGET(get(member, "marketplaces"), params({}))
    ).json()) as MarketplacesResponse;
    expect(theirs).toMatchObject({ isOwner: false, connect: [] });
  });

  it("the sync switch and disconnecting are the owner's, and only for their own shops", async () => {
    const { owner, member, ws } = await team();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const id = f.accounts.ebay;
    const byMember = await syncPOST(post(member, `marketplaces/${id}/sync`, { enabled: false }), params({ id }));
    expect((await byMember.json()).error.code).toBe("owner_only");
    const off = await syncPOST(post(owner, `marketplaces/${id}/sync`, { enabled: false }), params({ id }));
    expect(off.status).toBe(200);
    const [row] = await sql<
      { sync_enabled: boolean }[]
    >`select sync_enabled from public.channel_accounts where id = ${id}`;
    expect(row.sync_enabled).toBe(false);

    const other = await team();
    const theirs = await syncPOST(post(other.owner, `marketplaces/${id}/sync`, { enabled: true }), params({ id }));
    expect((await theirs.json()).error.message).toBe(
      "That marketplace could not be found. Refresh the page and try again.",
    );

    expect((await disconnectPOST(post(owner, `marketplaces/${id}/disconnect`, {}), params({ id }))).status).toBe(400);
    const gone = await disconnectPOST(post(owner, `marketplaces/${id}/disconnect`, { confirm: true }), params({ id }));
    expect((await gone.json()).notice).toBe(
      "eBay disconnected. Your listings are still live on eBay, and Mastore no longer updates them.",
    );
    const again = await disconnectPOST(post(owner, `marketplaces/${id}/disconnect`, { confirm: true }), params({ id }));
    expect((await again.json()).error.message).toBe(
      "That marketplace could not be found. Refresh the page and try again.",
    );
  });

  it("shop settings: the web's form, checked the same way, for one's own shops only", async () => {
    const { member, ws } = await team();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const id = f.accounts.ebay;
    const form = (await (
      await settingsGET(get(member, `marketplaces/${id}/settings`), params({ id }))
    ).json()) as ShopSettingsResponse;
    expect(form.sections[0]?.fields.map((x) => x.name)).toEqual([
      "ebay_shippingService",
      "ebay_shippingCost",
      "ebay_dispatchDays",
      "ebay_returns",
      "ebay_postalCode",
    ]);
    const bad = await settingsPOST(
      post(member, `marketplaces/${id}/settings`, {
        price_adjust_type: "none",
        price_round: "none",
        ebay_shippingService: "nope",
      }),
      params({ id }),
    );
    expect((await bad.json()).error.message).toBe("Check the postage and returns settings.");
    const ok = await settingsPOST(
      post(member, `marketplaces/${id}/settings`, {
        price_adjust_type: "percent",
        price_adjust_value: "10",
        price_round: "99",
        stock_buffer: "2",
        ebay_shippingService: "UK_RoyalMail48",
        ebay_shippingCost: "2.50",
        ebay_dispatchDays: "1",
        ebay_returns: "30_Buyer",
        ebay_postalCode: "b11 1lw",
      }),
      params({ id }),
    );
    expect((await ok.json()).notice).toBe("Shop settings saved. Every product uses them.");
    const [row] = await sql<
      { d: Record<string, string> }[]
    >`select account_settings->'defaults' as d from public.channel_accounts where id = ${id}`;
    expect(row.d).toMatchObject({ ebay_shippingCostMinor: "250", ebay_postalCode: "B11 1LW", stock_buffer: "2" });
    const other = await team();
    expect((await settingsGET(get(other.owner, `marketplaces/${id}/settings`), params({ id }))).status).toBe(404);
  });

  it("the import check never takes an empty stock box as 0", async () => {
    const { owner } = await team();
    expect((await importCheckGET(get(owner, "import-check"), params({}))).status).toBe(200);
    const res = await importCheckPOST(
      post(owner, "import-check", { decisions: [{ productIds: [randomUUID()], merge: true, stock: null }] }),
      params({}),
    );
    expect((await res.json()).error.message).toBe(
      "Enter how many you have for each item: a whole number, 0 or more. Nothing was changed.",
    );
  });
});

describe("Connecting from the app", () => {
  const VERIFIER = "phone-secret-".padEnd(48, "x");
  async function exemptOwner() {
    const t = await team();
    await sql`update public.workspaces set feature_flags = '{"billing_exempt": true}'::jsonb where id = ${t.ws}`;
    return t;
  }

  /** What the phone's sign-in browser does: start, the marketplace, back to the callback, in one browser. */
  async function signInThrough(url: string): Promise<URL> {
    const started = await startGET(new NextRequest(url), params({ channel: "storefront" }));
    expect(started.status).toBe(302);
    const to = new URL(started.headers.get("location") as string);
    expect(to.origin).toBe("https://marketplace.example");
    const nonce = /sync_oauth_nonce=([^;]+)/.exec(started.headers.get("set-cookie") ?? "")?.[1] as string;
    const state = to.searchParams.get("state") as string;
    const cb = new NextRequest(
      `http://localhost:3000/connect/storefront/callback?code=c1&state=${encodeURIComponent(state)}`,
      { headers: { cookie: `sync_oauth_nonce=${nonce}` } },
    );
    const done = await callbackGET(cb, params({ channel: "storefront" }));
    return new URL(done.headers.get("location") as string);
  }

  async function askToConnect(user: string): Promise<string> {
    const res = await connectPOST(
      post(user, "marketplaces/connect", { channel: "storefront", challenge: challengeOf(VERIFIER) }),
      params({}),
    );
    return ((await res.json()) as { url: string }).url;
  }

  it("only the owner gets a connect link, and only with a challenge", async () => {
    const { owner, member } = await exemptOwner();
    const res = await connectPOST(
      post(member, "marketplaces/connect", { channel: "storefront", challenge: challengeOf(VERIFIER) }),
      params({}),
    );
    expect((await res.json()).error.code).toBe("owner_only");
    const bare = await connectPOST(post(owner, "marketplaces/connect", { channel: "storefront" }), params({}));
    expect(bare.status).toBe(400);
  });

  it("connects through the marketplace's sign-in only when the app that asked finishes it, once", async () => {
    const { owner, ws } = await exemptOwner();
    const url = await askToConnect(owner);
    expect(url).toMatch(/^http:\/\/localhost:3000\/connect\/storefront\/start\?ticket=/);
    const back = await signInThrough(url);
    expect(back.protocol).toBe("mastore:");
    const pending = back.searchParams.get("pending") as string;
    const binding = back.searchParams.get("binding") as string;
    // Nothing is connected by the browser: only the finish below.
    expect(await sql`select 1 from public.channel_accounts where workspace_id = ${ws}`).toHaveLength(0);

    const wrong = await finishPOST(
      post(owner, "marketplaces/connect/finish", { pending, binding, verifier: "w".repeat(48) }),
      params({}),
    );
    expect(wrong.status).toBe(400);
    const res = await finishPOST(
      post(owner, "marketplaces/connect/finish", { pending, binding, verifier: VERIFIER }),
      params({}),
    );
    const done = (await res.json()) as { accountId: string; isNew: boolean; notice: string };
    expect(done.isNew).toBe(true);
    const [row] = await sql<
      { workspace_id: string }[]
    >`select workspace_id from public.channel_accounts where id = ${done.accountId}`;
    expect(row.workspace_id).toBe(ws);
    const again = await finishPOST(
      post(owner, "marketplaces/connect/finish", { pending, binding, verifier: VERIFIER }),
      params({}),
    );
    expect(again.status).toBe(400);
  });

  it("an attacker's link signed into by someone else connects nothing anywhere", async () => {
    // The attacker owns a workspace and has the app's verifier; the victim signs in to their own shop.
    const attacker = await exemptOwner();
    const victim = await exemptOwner();
    const url = await askToConnect(attacker.owner);
    const back = await signInThrough(url); // in the victim's browser
    const pending = back.searchParams.get("pending") as string;
    const binding = back.searchParams.get("binding") as string;
    // The victim's own app can't finish it (not their binding)...
    const byVictim = await finishPOST(
      post(victim.owner, "marketplaces/connect/finish", { pending, binding, verifier: VERIFIER }),
      params({}),
    );
    expect(byVictim.status).toBe(400);
    // Nor can the web's confirm page for store installs, even for someone who intercepted the token.
    expect(await findPendingConnection(pending)).toBeNull();
    expect(await claimPendingConnection(pending, attacker.ws)).toBeNull();
    expect(await claimPendingConnection(pending, victim.ws)).toBeNull();
    // ...and the attacker never sees the pending token: without it, their verifier is worth nothing.
    const guessed = await finishPOST(
      post(attacker.owner, "marketplaces/connect/finish", { pending: "guess", binding, verifier: VERIFIER }),
      params({}),
    );
    expect(guessed.status).toBe(400);
    for (const ws of [attacker.ws, victim.ws]) {
      expect(await sql`select 1 from public.channel_accounts where workspace_id = ${ws}`).toHaveLength(0);
    }
  });

  it("refuses a changed or stale ticket, a member's, and hands a callback from another browser back to the app", async () => {
    const { owner, member, ws } = await exemptOwner();
    const secret = process.env.OAUTH_STATE_SECRET as string;
    const challenge = challengeOf(VERIFIER);
    const start = (ticket: string) =>
      startGET(
        new NextRequest(`http://localhost:3000/connect/storefront/start?ticket=${encodeURIComponent(ticket)}`),
        params({ channel: "storefront" }),
      );
    const stale = createConnectTicket(
      secret,
      { workspaceId: ws, userId: owner, channel: "storefront", challenge },
      () => 1,
    );
    expect((await start(stale)).headers.get("location")).toMatch(/^mastore:\/\/connected\?error=/);
    const membersTicket = createConnectTicket(secret, {
      workspaceId: ws,
      userId: member,
      channel: "storefront",
      challenge,
    });
    expect((await start(membersTicket)).headers.get("location")).toMatch(/^mastore:\/\/connected\?error=/);
    const forEbay = createConnectTicket(secret, { workspaceId: ws, userId: owner, channel: "ebay", challenge });
    expect((await start(forEbay)).headers.get("location")).toMatch(/^mastore:\/\/connected\?error=/);

    const started = await start(
      createConnectTicket(secret, { workspaceId: ws, userId: owner, channel: "storefront", challenge }),
    );
    const state = new URL(started.headers.get("location") as string).searchParams.get("state") as string;
    const stranger = new NextRequest(
      `http://localhost:3000/connect/storefront/callback?code=c1&state=${encodeURIComponent(state)}`,
    );
    const r = await callbackGET(stranger, params({ channel: "storefront" }));
    expect(r.headers.get("location")).toMatch(/^mastore:\/\/connected\?error=/);
    expect(await sql`select 1 from public.channel_accounts where workspace_id = ${ws}`).toHaveLength(0);
  });

  it("a store-address channel: the address is checked when the app asks, and the ticket's is the one used", async () => {
    const { owner } = await exemptOwner();
    const seen: (string | undefined)[] = [];
    const woo = Object.assign(oauthFake(), {
      shopAddress: normaliseStore,
      buildAuthorizeUrl(input: { state: string; redirectUri: string; shop?: string }) {
        seen.push(input.shop);
        return new URL(`${input.shop}/wc-auth/v1/authorize?state=${encodeURIComponent(input.state)}`);
      },
    }) as unknown as ChannelConnector;
    setConnector("woocommerce", woo);
    try {
      const ask = (body: Record<string, unknown>) =>
        connectPOST(
          post(owner, "marketplaces/connect", { channel: "woocommerce", challenge: challengeOf(VERIFIER), ...body }),
          params({}),
        );
      const list = (await (
        await marketplacesGET(get(owner, "marketplaces"), params({}))
      ).json()) as MarketplacesResponse;
      expect(list.connect.find((c) => c.channel === "woocommerce")?.shopAddress?.label).toBe("Shop address");
      expect(list.connect.find((c) => c.channel === "ebay")?.shopAddress).toBeNull();

      expect((await (await ask({ shop: "http://shop.example.co.uk" })).json()).error.message).toBe(
        "That is not a WooCommerce store address. Check it and try again.",
      );
      expect((await (await ask({ shop: "https://localhost" })).json()).error.message).toMatch(/not a WooCommerce/);
      expect((await ask({})).status).toBe(400);

      const { url } = (await (await ask({ shop: "shop.example.co.uk/" })).json()) as { url: string };
      // An address added to the link is ignored: the ticket's, checked above, is used.
      const started = await startGET(
        new NextRequest(`${url}&shop=${encodeURIComponent("https://evil.example.com")}`),
        params({ channel: "woocommerce" }),
      );
      expect(started.status).toBe(302);
      expect(new URL(started.headers.get("location") as string).origin).toBe("https://shop.example.co.uk");
      expect(seen).toEqual(["https://shop.example.co.uk"]);
    } finally {
      setConnector("woocommerce", null);
    }
  });
});
