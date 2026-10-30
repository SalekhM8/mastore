import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";

/**
 * A yes from the seller before removing a product or ending a listing. An assistant asked to remove
 * something gets back what would happen and a short code; the change happens only when it calls again
 * with that code, which it is told to do only after the seller says yes in the chat. A flag the
 * assistant sets itself ("confirm: true") proved too easy to set without asking.
 *
 * The code is signed for this action, workspace and target, and lasts 10 to 20 minutes. Nothing is
 * stored.
 */

const WINDOW_S = 10 * 60;

function codeFor(action: string, workspaceId: string, target: string, window: number): string {
  const key = createHmac("sha256", env().OAUTH_STATE_SECRET).update("mastore-mcp-confirm-v1").digest();
  return createHmac("sha256", key)
    .update(`${action}:${workspaceId}:${target}:${window}`)
    .digest("base64url")
    .slice(0, 10);
}

export function confirmationCode(action: string, workspaceId: string, target: string, now = Date.now()): string {
  return codeFor(action, workspaceId, target, Math.floor(now / 1000 / WINDOW_S));
}

export function confirmed(
  action: string,
  workspaceId: string,
  target: string,
  code: string | undefined,
  now = Date.now(),
): boolean {
  if (!code) return false;
  const w = Math.floor(now / 1000 / WINDOW_S);
  return [w, w - 1].some((x) => safeEqual(code, codeFor(action, workspaceId, target, x)));
}
