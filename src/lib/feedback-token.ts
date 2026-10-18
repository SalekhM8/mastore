import { createHmac } from "node:crypto";
import { safeEqual } from "./crypto";

/**
 * Signed links for one-click survey answers in emails. The token names the workspace, the question
 * and when it was asked; the answer rides in the URL and is checked against the allowed list.
 * Valid for 30 days. Key derived from OAUTH_STATE_SECRET for this purpose alone.
 */

export type Question = "disappointment" | "exit";
export type AskedAt = "trial_day_10" | "paid_day_30" | "trial_ended";

export const ANSWERS: Record<Question, readonly string[]> = {
  disappointment: ["very", "somewhat", "not"],
  exit: ["price", "missing", "bug", "not_needed"],
};

interface Claims {
  readonly w: string;
  readonly q: Question;
  readonly at: AskedAt;
  readonly exp: number;
}

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("mastore-feedback-v1").digest();
}

export function signFeedback(secret: string, c: Omit<Claims, "exp">, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...c, exp: Math.floor(now / 1000) + 30 * 86400 })).toString("base64url");
  const sig = createHmac("sha256", key(secret)).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readFeedback(secret: string, token: string | null | undefined, now = Date.now()): Claims | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  if (!safeEqual(sig, createHmac("sha256", key(secret)).update(payload).digest("base64url"))) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Claims;
    if (typeof c.w !== "string" || !(c.q in ANSWERS) || typeof c.exp !== "number") return null;
    return c.exp * 1000 > now ? c : null;
  } catch {
    return null;
  }
}
