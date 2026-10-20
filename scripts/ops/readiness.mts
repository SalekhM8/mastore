/**
 * Ops: print what each connected shop of a workspace needs set up before a first listing.
 * Read-only. Usage: AMAZON_ENV=production tsx --env-file=.env.local scripts/ops/readiness.mts <workspaceId>
 */
import type { ChannelAccountRow } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { getConnector } from "@/jobs/connectors";
import { loadFreshAccount } from "@/jobs/credentials";

const ws = process.argv[2] ?? "";
const rows = await db()<ChannelAccountRow[]>`
  select * from public.channel_accounts where workspace_id = ${ws} and deleted_at is null and status in ('healthy','degraded')`;
for (const r of rows) {
  const c = getConnector(r.channel);
  if (!c?.shopReadiness) {
    console.log(r.channel, "nothing shop-level to set up");
    continue;
  }
  const loaded = await loadFreshAccount(r.channel, r.id);
  if (!loaded.ok) {
    console.log(r.channel, "could not load", loaded.reason);
    continue;
  }
  const res = await c.shopReadiness(loaded.context);
  console.log(r.channel, JSON.stringify(res.kind === "ok" ? res.value.map((i) => [i.label, i.ok]) : res));
}
process.exit(0);
