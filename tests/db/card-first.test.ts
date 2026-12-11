import { afterAll, describe, expect, it } from "vitest";
import { getWorkspaceBilling, markCardFirst } from "@/db/billing";
import { accessFor, billingState } from "@/domain/billing";
import { createUser, createWorkspaceFor, sql } from "./setup";

/**
 * The money path's first step against real Postgres: onboarding marks a new workspace card first, and
 * the app then holds it on Billing. From 22 Nov to 3 Dec the flag was stored as a JSON string, settings
 * became an array, and no new workspace was ever held.
 */

const made: string[] = [];

afterAll(async () => {
  if (made.length) await sql`delete from public.workspaces where id = any(${made})`;
});

describe("card first", () => {
  it("keeps settings an object and holds the new workspace on Billing", async () => {
    const ws = await createWorkspaceFor(await createUser());
    made.push(ws);
    await sql`update public.workspaces set settings = settings || '{"weekly_email": false}'::jsonb where id = ${ws}`;

    await markCardFirst(ws);

    const [row] = await sql<{ t: string; card_first: string | null; weekly: string | null }[]>`
      select jsonb_typeof(settings) t, settings->>'card_first' card_first, settings->>'weekly_email' weekly
      from public.workspaces where id = ${ws}`;
    expect(row).toEqual({ t: "object", card_first: "true", weekly: "false" });

    const billing = await getWorkspaceBilling(ws);
    if (!billing) throw new Error("workspace billing row missing");
    const access = accessFor(billingState(billing), new Date(), billing.settings);
    expect(access).toMatchObject({ kind: "locked", reason: "card_first" });
  });
});
