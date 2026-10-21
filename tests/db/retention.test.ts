import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { upsertConnectedAccount, workspacesEverConnected } from "@/db/channel-accounts";
import { purgeOldWebhookReceipts } from "@/db/webhook-events";
import { createUser, createWorkspaceFor, sql } from "./setup";

afterAll(async () => {
  await sql.end();
});

describe("eBay account-deletion notices", () => {
  it("match a workspace that ever connected that eBay account, disconnected or not, and nobody else", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const ebayUser = `ebay-${randomUUID().slice(0, 8)}`;
    const acct = await upsertConnectedAccount({
      workspaceId: ws,
      channel: "ebay",
      externalAccountId: ebayUser,
      displayName: "Old shop",
      marketplace: "GB",
      bundle: { accessToken: "tok", scopes: [] },
    });
    await sql`update public.channel_accounts set deleted_at = now() where id = ${acct}`;
    expect(await workspacesEverConnected("ebay", [ebayUser])).toEqual([ws]);
    expect(await workspacesEverConnected("ebay", [`stranger-${randomUUID()}`])).toEqual([]);
    expect(await workspacesEverConnected("etsy", [ebayUser])).toEqual([]);
  });
});

describe("webhook retention", () => {
  it("deletes receipts older than 30 days and keeps newer ones", async () => {
    const old = `old-${randomUUID()}`;
    const fresh = `fresh-${randomUUID()}`;
    for (const [id, days] of [
      [old, 31],
      [fresh, 29],
    ] as const) {
      await sql`
        insert into public.webhook_events (channel, external_event_id, headers, body, payload_hash, topic, received_at)
        values ('ebay', ${id}, '{}'::jsonb, '{}', ${id}, 'TEST', now() - make_interval(days => ${days}))`;
    }
    expect(await purgeOldWebhookReceipts(new Date(), 1)).toBeGreaterThanOrEqual(1);
    const left = await sql<{ external_event_id: string }[]>`
      select external_event_id from public.webhook_events where external_event_id in (${old}, ${fresh})`;
    expect(left.map((r) => r.external_event_id)).toEqual([fresh]);
  });
});
