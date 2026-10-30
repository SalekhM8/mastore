import Link from "next/link";
import { AuthShell, authLink } from "@/components/auth/AuthShell";
import { Button, ButtonLink } from "@/components/ui";
import { findInvite } from "@/db/team";
import { currentUser } from "@/lib/supabase/server";
import { joinWorkspace } from "./actions";

export const metadata = { title: "Join a team" };

export default async function InvitePage(props: PageProps<"/invite/[token]">) {
  const { token } = await props.params;
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const invite = await findInvite(token);
  const open = invite && !invite.accepted_at && !invite.revoked_at && invite.expires_at.getTime() > Date.now();
  if (!invite || !open) {
    return (
      <AuthShell title="This invite has ended" error={error}>
        <p className="mt-4 text-ink-2">
          It expired, was cancelled, or was already used. Ask the person who invited you to send a new one.
        </p>
      </AuthShell>
    );
  }
  const user = await currentUser();
  const here = `/invite/${token}`;
  return (
    <AuthShell title={`Join ${invite.workspace_name}`} error={error}>
      <p className="mt-4 text-ink-2">
        {invite.invited_by_email ?? "The owner"} invited <span className="font-semibold text-ink">{invite.email}</span>{" "}
        to help run {invite.workspace_name} on Mastore.
      </p>
      {user ? (
        (user.email ?? "").toLowerCase() === invite.email ? (
          <form action={joinWorkspace} className="mt-6">
            <input type="hidden" name="token" value={token} />
            <Button type="submit" className="w-full">
              Join {invite.workspace_name}
            </Button>
          </form>
        ) : (
          <div className="mt-6 space-y-3">
            <p className="text-ink">
              You're signed in as {user.email}. Sign out, then sign in or create an account with {invite.email}.
            </p>
            <form action="/auth/signout" method="post">
              <input type="hidden" name="next" value={here} />
              <Button type="submit" tone="secondary" className="w-full">
                Sign out
              </Button>
            </form>
          </div>
        )
      ) : (
        <div className="mt-6 flex flex-col gap-3">
          <ButtonLink href={`/signup?next=${encodeURIComponent(here)}`} className="w-full">
            Create an account with {invite.email}
          </ButtonLink>
          <p className="t-small text-ink-2">
            Already have one?{" "}
            <Link href={`/login?next=${encodeURIComponent(here)}`} className={authLink}>
              Sign in
            </Link>
          </p>
        </div>
      )}
    </AuthShell>
  );
}
