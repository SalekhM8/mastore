import type { JWK } from "@supabase/supabase-js";

/**
 * The project's public JWT signing key (published at /auth/v1/.well-known/jwks.json), bundled so a
 * fresh server instance verifies a session without first downloading it (about 300 ms). Public by
 * design: it only verifies. If Supabase rotates the key, a token signed with a key that is not here
 * makes auth-js download the current set, so a stale copy costs one fetch, never a sign-out. Refresh
 * this file after a rotation.
 */
export const SUPABASE_JWKS: { keys: JWK[] } = {
  keys: [
    {
      alg: "ES256",
      crv: "P-256",
      ext: true,
      key_ops: ["verify"],
      kid: "1da67364-475f-430e-b108-c1f99b655459",
      kty: "EC",
      use: "sig",
      x: "Qvp3-IltbeY5t5FC-HK00h_Nk_gwgdaX9f4c39QuwTs",
      y: "C4TlTWAWTCmnVknwGXi85ZMvBFFgZkhYdtVPX7jy-8o",
    },
  ],
};
