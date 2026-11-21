import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui";
import { accessFor, billingState } from "@/domain/billing";
import { env } from "@/lib/env";
import { AUTHORIZE_KEYS, type AuthorizeParams, checkAuthorize } from "@/lib/mcp/authorize";
import { assistantAccess, isOwner } from "@/lib/mcp/session";
import { currentUser } from "@/lib/supabase/server";
import { firstWorkspace } from "@/lib/workspace";
import { decideConnection } from "./actions";

const CAN = [
  "See your products, stock, sales, returns and marketplaces",
  "Add and edit products, and publish them to your connected marketplaces",
  "Change stock and prices everywhere",
  "Remove products and end listings, after asking you in the chat",
];

/** "Claude wants to connect to Mastore": the OAuth consent page for the Claude and ChatGPT connector. */
export default async function AuthorizePage(props: PageProps<"/oauth/authorize">) {
  const sp = await props.searchParams;
  const params: AuthorizeParams = {};
  for (const k of AUTHORIZE_KEYS) {
    const v = sp[k];
    if (typeof v === "string" && v) params[k] = v;
  }
  const check = await checkAuthorize(env().OAUTH_STATE_SECRET, params);
  if (!check.ok && "redirect" in check) redirect(check.redirect);
  if (!check.ok) {
    return (
      <AuthShell title="This connection can't go ahead" error={check.message}>
        <Link href="/app" className="t-small font-semibold text-orange-600 hover:underline">
          Go to Mastore
        </Link>
      </AuthShell>
    );
  }
  const user = await currentUser();
  if (!user) {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${qs}`)}`);
  }
  const workspace = await firstWorkspace();
  if (!workspace) {
    return (
      <AuthShell title="Finish setting up Mastore first">
        <p className="text-ink-2">Name your workspace and connect a marketplace, then add the connector again.</p>
        <Link
          href="/app/onboarding"
          className="mt-4 inline-block t-small font-semibold text-orange-600 hover:underline"
        >
          Set up Mastore
        </Link>
      </AuthShell>
    );
  }
  const allowed = await assistantAccess(workspace.id);
  if (allowed === "locked") {
    // Say why, so the owner knows what to do: a failed payment needs a card, anything else a plan.
    const a = accessFor(billingState(workspace), new Date(), workspace.settings);
    const reason = a.kind === "locked" ? a.reason : "trial_over";
    const lock = {
      past_due: {
        title: "A payment for Mastore failed",
        body: "has an unpaid invoice and the 7-day grace period has ended. Update the card on the Billing page, then add the connector again.",
        link: "Update your card",
      },
      paused: {
        title: "This Mastore subscription is paused",
        body: "has a paused subscription. Resume it from the Billing page, then add the connector again.",
        link: "Go to Billing",
      },
      cancelled: {
        title: "This Mastore subscription has ended",
        body: "has no active plan. Choose a plan, then add the connector again.",
        link: "Choose a plan",
      },
      card_first: {
        title: "Start your free week first",
        body: "hasn't started its 7 free days yet. Add a card on the Billing page (nothing is taken until day 8), then add the connector again.",
        link: "Start your free week",
      },
      trial_over: {
        title: "Your Mastore trial has ended",
        body: "has no plan yet. Choose a plan, then add the connector again.",
        link: "Choose a plan",
      },
    }[reason];
    return (
      <AuthShell title={lock.title}>
        <p className="text-ink-2">
          The <span className="font-semibold text-ink">{workspace.name}</span> workspace {lock.body}
        </p>
        <Link href="/app/billing" className="mt-4 inline-block t-small font-semibold text-orange-600 hover:underline">
          {lock.link}
        </Link>
      </AuthShell>
    );
  }
  if (!(await isOwner(workspace.id, user.id))) {
    return (
      <AuthShell title="Ask the workspace owner">
        <p className="text-ink-2">
          Only the owner of <span className="font-semibold text-ink">{workspace.name}</span> can connect Claude or
          ChatGPT to it.
        </p>
        <Link href="/app" className="mt-4 inline-block t-small font-semibold text-orange-600 hover:underline">
          Go to Mastore
        </Link>
      </AuthShell>
    );
  }
  if (allowed === "plan") {
    return (
      <AuthShell title="Claude and ChatGPT are on the Growth plan">
        <p className="text-ink-2">
          The <span className="font-semibold text-ink">{workspace.name}</span> workspace is on Starter. Move to Growth
          or Pro, then add the connector again.
        </p>
        <Link href="/app/billing" className="mt-4 inline-block t-small font-semibold text-orange-600 hover:underline">
          See plans
        </Link>
      </AuthShell>
    );
  }
  const name = check.client.name;
  const returnHost = new URL(check.redirectUri).host;
  return (
    <AuthShell title={`Connect ${name} to Mastore`}>
      <p className="text-ink-2">
        {name} will manage the <span className="font-semibold text-ink">{workspace.name}</span> workspace as{" "}
        {user.email ?? "you"}. It will be able to:
      </p>
      <ul className="mt-3 flex list-disc flex-col gap-1.5 pl-5 text-[15px] text-ink-2">
        {CAN.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <p className="mt-4 t-small text-ink-2">
        You will go back to <span className="font-semibold text-ink">{returnHost}</span>. Disconnect it any time from AI
        assistants in Mastore.
      </p>
      <form action={decideConnection} className="mt-6 flex flex-wrap items-center gap-3">
        {Object.entries(params).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <Button type="submit" name="decision" value="allow">
          Allow
        </Button>
        <Button type="submit" name="decision" value="deny" tone="tertiary">
          Cancel
        </Button>
      </form>
    </AuthShell>
  );
}
