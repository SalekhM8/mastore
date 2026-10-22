import { afterAll, describe, expect, it } from "vitest";
import {
  claimPendingConnection,
  findPendingConnection,
  loadAccountContext,
  savePendingConnection,
} from "@/db/channel-accounts";
import { asUser, createUser, createWorkspaceFor, sql } from "./setup";

/** App-store installs: the shop waits encrypted, is claimed once by the confirming workspace, then is gone. */

afterAll(async () => {
  await sql.end();
});

const bundle = { accessToken: "tok-secret", refreshToken: "ref-secret", scopes: [], extra: { shopCipher: "c" } };

describe("pending connections", () => {
  it("connects the shop to the confirming workspace once, with its credentials", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const ext = `shop-${Math.random().toString(36).slice(2, 8)}`;
    const token = await savePendingConnection({
      channel: "tiktok",
      externalAccountId: ext,
      displayName: "Test shop",
      marketplace: "GB",
      bundle,
    });
    expect((await findPendingConnection(token))?.displayName).toBe("Test shop");

    const claimed = await claimPendingConnection(token, ws);
    expect(claimed?.pending.externalAccountId).toBe(ext);
    const ctx = await loadAccountContext(claimed?.accountId as string);
    expect(ctx?.context.credentials.accessToken).toBe("tok-secret");
    expect(ctx?.row.workspace_id).toBe(ws);

    expect(await claimPendingConnection(token, ws)).toBeNull();
    expect(await findPendingConnection(token)).toBeNull();
    const [row] = await sql<{ n: number }[]>`
      select octet_length(credentials_ciphertext) as n from public.pending_connections where external_account_id = ${ext}`;
    expect(row?.n).toBe(1);
  });

  it("an expired or unknown token connects nothing, and no signed-in user can read the table", async () => {
    const user = await createUser();
    const ws = await createWorkspaceFor(user);
    const token = await savePendingConnection({
      channel: "tiktok",
      externalAccountId: "old",
      displayName: "Old",
      marketplace: "GB",
      bundle,
    });
    await sql`update public.pending_connections set expires_at = now() - interval '1 minute' where external_account_id = 'old'`;
    expect(await claimPendingConnection(token, ws)).toBeNull();
    expect(await claimPendingConnection("not-a-token", ws)).toBeNull();
    await expect(asUser(user, (tx) => tx`select * from public.pending_connections`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it("an app connect's token and a store install's never open each other's door", async () => {
    const bundle = { accessToken: "tok", scopes: [] };
    const base = { channel: "tiktok" as const, displayName: "Shop", marketplace: "GB", bundle };
    const appToken = await savePendingConnection({ ...base, externalAccountId: `app-${Date.now()}`, purpose: "app" });
    const storeToken = await savePendingConnection({ ...base, externalAccountId: `store-${Date.now()}` });
    expect(await findPendingConnection(appToken)).toBeNull();
    expect(await findPendingConnection(storeToken, "app")).toBeNull();
    expect((await findPendingConnection(appToken, "app"))?.displayName).toBe("Shop");
    expect((await findPendingConnection(storeToken))?.displayName).toBe("Shop");
    const [row] = await sql<{ minutes: number }[]>`
      select round(extract(epoch from (expires_at - now())) / 60)::int as minutes from public.pending_connections
      where external_account_id like 'app-%' order by created_at desc limit 1`;
    expect(row.minutes).toBeLessThanOrEqual(10);
  });
});
