import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptInvite,
  findInvite,
  listOpenInvites,
  removeMember,
  revokeInvite,
  seatsTaken,
  upsertInvite,
} from "@/db/team";
import { isMember } from "@/lib/mcp/session";
import { asUser, createUser, createWorkspaceFor, sql } from "./setup";

/** Team invites against real Postgres: one-time links, seat limits, removal, and who can see invites. */

let owner: string;
let ws: string;

beforeAll(async () => {
  owner = await createUser();
  ws = await createWorkspaceFor(owner);
});
afterAll(async () => {
  await sql.end();
});

describe("team invites", () => {
  it("an invite link adds the member once, and only within the seat limit", async () => {
    const a = await createUser();
    const { token } = await upsertInvite({ workspaceId: ws, email: "A@Example.com", invitedBy: owner });
    expect((await findInvite(token))?.email).toBe("a@example.com");
    expect(await seatsTaken(ws)).toBe(2);
    expect(await acceptInvite({ token, userId: a, seats: 5 })).toEqual({ result: "joined", workspaceId: ws });
    expect(await acceptInvite({ token, userId: a, seats: 5 })).toEqual({ result: "invalid" });
    expect(await isMember(ws, a)).toBe(true);

    const b = await createUser();
    const second = await upsertInvite({ workspaceId: ws, email: "b@example.com", invitedBy: owner });
    expect(await acceptInvite({ token: second.token, userId: b, seats: 2 })).toEqual({
      result: "full",
      workspaceId: ws,
    });
    expect(await isMember(ws, b)).toBe(false);
  });

  it("sending again replaces the token, so the old link stops working", async () => {
    const first = await upsertInvite({ workspaceId: ws, email: "c@example.com", invitedBy: owner });
    const again = await upsertInvite({ workspaceId: ws, email: "c@example.com", invitedBy: owner });
    expect(first.id).toBe(again.id);
    expect(await findInvite(first.token)).toBeNull();
    expect(await findInvite(again.token)).not.toBeNull();
  });

  it("a cancelled or expired invite cannot be used", async () => {
    const u = await createUser();
    const cancelled = await upsertInvite({ workspaceId: ws, email: "d@example.com", invitedBy: owner });
    expect(await revokeInvite(ws, cancelled.id)).toBe(true);
    expect((await acceptInvite({ token: cancelled.token, userId: u, seats: 5 })).result).toBe("invalid");
    const old = await upsertInvite({
      workspaceId: ws,
      email: "e@example.com",
      invitedBy: owner,
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect((await acceptInvite({ token: old.token, userId: u, seats: 5 })).result).toBe("invalid");
  });

  it("removing a member ends their access; the owner can never be removed", async () => {
    const m = await createUser();
    const { token } = await upsertInvite({ workspaceId: ws, email: "f@example.com", invitedBy: owner });
    await acceptInvite({ token, userId: m, seats: 10 });
    expect(await removeMember(ws, m)).toBe(true);
    expect(await isMember(ws, m)).toBe(false);
    expect(await removeMember(ws, owner)).toBe(false);
  });

  it("only the owner can read invites; a member sees none and cannot create one", async () => {
    const m = await createUser();
    const { token } = await upsertInvite({ workspaceId: ws, email: "g@example.com", invitedBy: owner });
    await acceptInvite({ token, userId: m, seats: 10 });
    const asOwner = await asUser(owner, (tx) => tx`select id from public.workspace_invites where workspace_id = ${ws}`);
    const asMember = await asUser(m, (tx) => tx`select id from public.workspace_invites where workspace_id = ${ws}`);
    expect(asOwner.length).toBeGreaterThan(0);
    expect(asMember.length).toBe(0);
    await expect(
      asUser(
        m,
        (tx) =>
          tx`insert into public.workspace_invites (workspace_id, email, token_hash, expires_at) values (${ws}, 'x@y.z', ${"0".repeat(64)}, now())`,
      ),
    ).rejects.toThrow(/permission denied/);
    expect((await listOpenInvites(ws)).every((i) => i.email !== "g@example.com")).toBe(true);
  });
});
