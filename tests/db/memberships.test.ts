import { afterAll, describe, expect, it } from "vitest";
import { membershipsForUser } from "@/db/memberships";
import { createUser, createWorkspaceFor, sql } from "./setup";

afterAll(async () => {
  await sql.end();
});

describe("the workspace lookup every page starts with", () => {
  it("returns only the user's own workspaces, with their role, and never a deleted one", async () => {
    const me = await createUser();
    const other = await createUser();
    const mine = await createWorkspaceFor(me);
    const theirs = await createWorkspaceFor(other);
    const gone = await createWorkspaceFor(me);
    await sql`update public.workspaces set deleted_at = now() where id = ${gone}`;
    // A member of someone else's workspace sees it as a member.
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${theirs}, ${me}, 'member')`;

    const rows = await membershipsForUser(me);
    expect(rows.map((r) => [r.id, r.role])).toEqual([
      [mine, "owner"],
      [theirs, "member"],
    ]);
    expect((await membershipsForUser(other)).map((r) => r.id)).toEqual([theirs]);
  });
});
