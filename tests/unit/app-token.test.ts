import { describe, expect, it } from "vitest";
import { userFromToken } from "@/lib/app-api/context";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
// The project's real key id, so these reach the real local signature path rather than a key download.
const KID = "1da67364-475f-430e-b108-c1f99b655459";

/** The real token check (no mocks), with tokens that must never pass and must not need the network. */
describe("app token check", () => {
  it("refuses garbage", async () => {
    expect(await userFromToken("not-a-token")).toBeNull();
  });

  it("refuses an expired token before checking its signature", async () => {
    const token = `${b64({ alg: "ES256", kid: KID, typ: "JWT" })}.${b64({ sub: "u1", exp: 1_000_000 })}.c2ln`;
    expect(await userFromToken(token)).toBeNull();
  });

  it("refuses an unsigned token (alg none) instead of throwing", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `${b64({ alg: "none", kid: KID, typ: "JWT" })}.${b64({ sub: "u1", exp })}.`;
    expect(await userFromToken(token)).toBeNull();
  });

  it("refuses a forged ES256 signature", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const sig = Buffer.alloc(64, 7).toString("base64url");
    const token = `${b64({ alg: "ES256", kid: KID, typ: "JWT" })}.${b64({ sub: "u1", exp, role: "authenticated" })}.${sig}`;
    expect(await userFromToken(token)).toBeNull();
  });
});
