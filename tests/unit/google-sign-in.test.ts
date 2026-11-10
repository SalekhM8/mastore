import { afterEach, describe, expect, it, vi } from "vitest";
import { googleSignInEnabled } from "@/lib/google-sign-in";

/** The Google button shows only when Supabase says the provider is on. */
describe("googleSignInEnabled", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (body: unknown, ok = true) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok, json: async () => body })),
    );

  it("is on only when Supabase reports Google enabled", async () => {
    reply({ external: { email: true, google: true } });
    expect(await googleSignInEnabled()).toBe(true);
    reply({ external: { email: true, google: false } });
    expect(await googleSignInEnabled()).toBe(false);
  });

  it("stays off when Supabase cannot be reached", async () => {
    reply({}, false);
    expect(await googleSignInEnabled()).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("down"))),
    );
    expect(await googleSignInEnabled()).toBe(false);
  });
});
