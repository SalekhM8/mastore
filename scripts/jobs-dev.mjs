/**
 * Local stand-in for Supabase pg_cron: posts to the local job runner tick once a minute, the way
 * private.request_jobs_tick() does in production. Run beside `pnpm dev` with `pnpm jobs:dev`.
 * Reads JOBS_CRON_SECRET from .env.local (the dev server reads the same value).
 */
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]),
);
const secret = process.env.JOBS_CRON_SECRET ?? env.JOBS_CRON_SECRET;
const url = process.env.JOBS_TICK_URL ?? "http://localhost:3000/api/jobs/tick";
if (!secret) {
  console.error("Set JOBS_CRON_SECRET in .env.local (openssl rand -hex 32), then restart pnpm dev.");
  process.exit(1);
}

async function once() {
  try {
    const res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
    console.log(new Date().toLocaleTimeString("en-GB"), "tick", res.status);
  } catch (e) {
    console.log(new Date().toLocaleTimeString("en-GB"), "tick failed:", e.message);
  }
}

await once();
setInterval(once, 60_000);
