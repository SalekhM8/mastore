import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { acceptableRedirect, cleanName, resolveClient } from "@/lib/mcp/clients";
import { clientSecretFor, pkceMatches, readClaims, signClaims } from "@/lib/mcp/tokens";

const SECRET = "x".repeat(48);
const OTHER = "y".repeat(48);
const now = Math.floor(Date.now() / 1000);

describe("connector tokens", () => {
  const access = { k: "access" as const, cid: "c", u: "u1", w: "w1", g: 0, exp: now + 60, j: "j" };

  it("round-trips a token of the right kind", () => {
    const t = signClaims(SECRET, access);
    expect(t.startsWith("mat_")).toBe(true);
    expect(readClaims(SECRET, t, "access")).toMatchObject({ u: "u1", w: "w1" });
  });

  it("rejects another kind, another key, a changed payload and an expired token", () => {
    const t = signClaims(SECRET, access);
    expect(readClaims(SECRET, t, "refresh")).toBeNull();
    expect(readClaims(OTHER, t, "access")).toBeNull();
    const [payload, sig] = t.slice(4).split(".");
    const forged = Buffer.from(JSON.stringify({ ...access, w: "someone-else" })).toString("base64url");
    expect(readClaims(SECRET, `mat_${forged}.${sig}`, "access")).toBeNull();
    expect(payload).toBeTruthy();
    expect(readClaims(SECRET, signClaims(SECRET, { ...access, exp: now - 1 }), "access")).toBeNull();
    expect(readClaims(SECRET, "mat_garbage", "access")).toBeNull();
    expect(readClaims(SECRET, undefined, "access")).toBeNull();
  });

  it("checks PKCE S256 and refuses short verifiers", () => {
    const verifier = "a".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches("b".repeat(50), challenge)).toBe(false);
    expect(pkceMatches("short", challenge)).toBe(false);
  });

  it("derives a stable client secret per client", () => {
    expect(clientSecretFor(SECRET, "a")).toBe(clientSecretFor(SECRET, "a"));
    expect(clientSecretFor(SECRET, "a")).not.toBe(clientSecretFor(SECRET, "b"));
  });
});

describe("connector clients", () => {
  it("accepts https redirects and http only on this machine", () => {
    expect(acceptableRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(acceptableRedirect("http://localhost:6274/cb")).toBe(true);
    expect(acceptableRedirect("http://evil.example/cb")).toBe(false);
    expect(acceptableRedirect("javascript:alert(1)")).toBe(false);
    expect(acceptableRedirect("https://x.example/cb#frag")).toBe(false);
  });

  it("keeps client names to plain short text", () => {
    expect(cleanName("<b>Claude</b>\u0007", "x")).toBe("bClaude/b");
    expect(cleanName("", "fallback")).toBe("fallback");
    expect(cleanName("a".repeat(100), "x")).toHaveLength(60);
  });

  it("resolves a registered client and refuses unknown or unfetchable ids", async () => {
    const id = signClaims(SECRET, { k: "client", n: "Claude", r: ["https://claude.ai/cb"], a: "none", iat: now });
    expect(await resolveClient(SECRET, id)).toMatchObject({ name: "Claude", redirectUris: ["https://claude.ai/cb"] });
    expect(await resolveClient(OTHER, id)).toBeNull();
    expect(await resolveClient(SECRET, "http://127.0.0.1/meta.json")).toBeNull();
    expect(await resolveClient(SECRET, "https://localhost/meta.json")).toBeNull();
    expect(await resolveClient(SECRET, "https://10.0.0.1/meta.json")).toBeNull();
  });
});

describe("photo upload tokens", () => {
  const upload = { k: "upload" as const, cid: "c", u: "u1", w: "w1", g: 0, p: "p1", exp: now + 60, j: "j" };

  it("carry their one product and are never taken for an access token, nor the other way round", () => {
    const t = signClaims(SECRET, upload);
    expect(t.startsWith("mup_")).toBe(true);
    expect(readClaims(SECRET, t, "upload")).toMatchObject({ p: "p1", w: "w1" });
    expect(readClaims(SECRET, t, "access")).toBeNull();
    const access = signClaims(SECRET, { k: "access", cid: "c", u: "u1", w: "w1", g: 0, exp: now + 60, j: "j" });
    expect(readClaims(SECRET, access, "upload")).toBeNull();
    expect(readClaims(SECRET, `mup_${access.slice(4)}`, "upload")).toBeNull();
    expect(readClaims(SECRET, signClaims(SECRET, { ...upload, exp: now - 1 }), "upload")).toBeNull();
  });
});
