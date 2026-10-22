import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

// Signed out: no session claims.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: async () => ({ data: null, error: null }) } }),
}));

const to = async (path: string) =>
  (await proxy(new NextRequest(`https://mastorehq.com${path}`))).headers.get("location");

describe("the sign-in gate, signed out", () => {
  it("sends the web's pages and a plain connect start to sign in", async () => {
    expect(await to("/app")).toMatch(/\/login\?next=%2Fapp$/);
    expect(await to("/connect/ebay/start")).toMatch(/\/login\?next=/);
    expect(await to("/connect/instant?account=x")).toMatch(/\/login\?next=/);
  });

  it("lets through the phone app's connect start (it checks its ticket) and marketplace callbacks", async () => {
    expect(await to("/connect/ebay/start?ticket=abc")).toBeNull();
    expect(await to("/connect/ebay/callback?code=1&state=s")).toBeNull();
    // Only the start: a ticket on any other connect page changes nothing.
    expect(await to("/connect/confirm?ticket=abc")).toMatch(/\/login\?next=/);
  });
});
