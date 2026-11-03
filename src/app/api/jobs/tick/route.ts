import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { tick } from "@/jobs/tick";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";

/**
 * The job runner's clock: Supabase pg_cron posts here once a minute (private.request_jobs_tick, with
 * the secret from Vault). Answers at once, then runs the minute's work after the response, for up to
 * five minutes. Anyone without the secret gets 401 and nothing runs.
 */
export const maxDuration = 300;

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function POST(request: Request): Promise<Response> {
  const secret = env().JOBS_CRON_SECRET;
  if (!secret) return new Response("not configured", { status: 503 });
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!timingSafeEqual(digest(given), digest(secret))) return new Response("unauthorized", { status: 401 });

  after(async () => {
    const log = withContext({ channel: "jobs" });
    const started = Date.now();
    try {
      const out = await tick();
      log.info({ ms: Date.now() - started, parts: Object.keys(out).length }, "tick done");
    } catch (e) {
      log.error({ err: e }, "tick failed");
    }
  });
  return new Response(null, { status: 202 });
}
