import { describe, expect, it } from "vitest";
import {
  appReturn,
  challengeOf,
  claimsApp,
  createBinding,
  createConnectTicket,
  verifyBinding,
  verifyConnectTicket,
} from "@/lib/app-connect";
import { createOAuthState, verifyOAuthState } from "@/lib/oauth-state";

const SECRET = "x".repeat(48);
const VERIFIER = "v".repeat(43);
const WHO = { workspaceId: "w1", userId: "u1", channel: "ebay", challenge: challengeOf(VERIFIER) };

describe("the app's connect ticket", () => {
  it("is valid for two minutes, for whom it names", () => {
    const t = createConnectTicket(SECRET, WHO, () => 1000);
    expect(verifyConnectTicket(SECRET, t, () => 1100)).toMatchObject(WHO);
    expect(verifyConnectTicket(SECRET, t, () => 1121)).toBeNull();
  });

  it("is refused when changed, signed with another secret, or without a challenge", () => {
    const t = createConnectTicket(SECRET, WHO);
    const [payload, sig] = t.split(".");
    const other = Buffer.from(JSON.stringify({ ...WHO, workspaceId: "w2", exp: 9e9, jti: "j" })).toString("base64url");
    expect(verifyConnectTicket(SECRET, `${other}.${sig}`)).toBeNull();
    expect(verifyConnectTicket("y".repeat(48), t)).toBeNull();
    expect(verifyConnectTicket(SECRET, `${payload}`)).toBeNull();
    expect(verifyConnectTicket(SECRET, createConnectTicket(SECRET, { ...WHO, challenge: "short" }))).toBeNull();
  });

  it("carries a store's address when the app gave one, signed with the rest", () => {
    const t = createConnectTicket(SECRET, { ...WHO, channel: "shopify", shop: "my-shop.myshopify.com" });
    expect(verifyConnectTicket(SECRET, t)?.shop).toBe("my-shop.myshopify.com");
    expect(verifyConnectTicket(SECRET, createConnectTicket(SECRET, WHO))?.shop).toBeUndefined();
    // The address can't be swapped without breaking the signature.
    const [, sig] = t.split(".");
    const swapped = Buffer.from(
      JSON.stringify({ ...WHO, channel: "shopify", shop: "evil.myshopify.com", exp: 9e9, jti: "j" }),
    ).toString("base64url");
    expect(verifyConnectTicket(SECRET, `${swapped}.${sig}`)).toBeNull();
    // A signed ticket whose address is not text is refused.
    const odd = createConnectTicket(SECRET, { ...WHO, shop: 7 as unknown as string });
    expect(verifyConnectTicket(SECRET, odd)).toBeNull();
  });

  it("can never pass for an OAuth state or a binding, nor the reverse", () => {
    const t = createConnectTicket(SECRET, WHO);
    expect(verifyOAuthState(SECRET, t, "anything").ok).toBe(false);
    const { state, nonce } = createOAuthState(SECRET, WHO);
    expect(verifyOAuthState(SECRET, state, nonce).ok).toBe(true);
    expect(verifyConnectTicket(SECRET, state)).toBeNull();
    const finish = { token: "p", verifier: VERIFIER, userId: "u1", workspaceId: "w1" };
    expect(verifyBinding(SECRET, t, finish)).toBeNull();
    expect(verifyBinding(SECRET, state, finish)).toBeNull();
  });
});

describe("the binding a parked connection carries", () => {
  const b = () =>
    createBinding(SECRET, { token: "pending-1", workspaceId: "w1", userId: "u1", challenge: challengeOf(VERIFIER) });
  const finish = { token: "pending-1", verifier: VERIFIER, userId: "u1", workspaceId: "w1" };

  it("is claimed only with the verifier, by the same user and workspace, for the same token", () => {
    expect(verifyBinding(SECRET, b(), finish)).not.toBeNull();
    expect(verifyBinding(SECRET, b(), { ...finish, verifier: "w".repeat(43) })).toBeNull();
    expect(verifyBinding(SECRET, b(), { ...finish, userId: "u2" })).toBeNull();
    expect(verifyBinding(SECRET, b(), { ...finish, workspaceId: "w2" })).toBeNull();
    expect(verifyBinding(SECRET, b(), { ...finish, token: "pending-2" })).toBeNull();
  });

  it("lasts ten minutes", () => {
    const old = createBinding(
      SECRET,
      { token: "pending-1", workspaceId: "w1", userId: "u1", challenge: challengeOf(VERIFIER) },
      () => 1000,
    );
    expect(verifyBinding(SECRET, old, finish, () => 1599)).not.toBeNull();
    expect(verifyBinding(SECRET, old, finish, () => 1601)).toBeNull();
  });
});

describe("the app's address", () => {
  it("carries a pending connection or an error, never an account", () => {
    expect(appReturn({ error: "No." })).toBe("mastore://connected?error=No.");
    expect(appReturn({ pending: "p1", binding: "b1" })).toBe("mastore://connected?pending=p1&binding=b1");
  });

  it("an app flag in a state is read only to route an error", () => {
    const { state } = createOAuthState(SECRET, { ...WHO, app: true });
    expect(claimsApp(state)).toBe(true);
    expect(claimsApp(createOAuthState(SECRET, WHO).state)).toBe(false);
    expect(claimsApp("rubbish")).toBe(false);
    expect(claimsApp(null)).toBe(false);
  });
});
