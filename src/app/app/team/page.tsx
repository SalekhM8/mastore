import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Badge, Button, ButtonLink, Card, Field, inputClass, Notice, PageHeader, SectionTitle } from "@/components/ui";
import { listMembers, listOpenInvites, ownerEmail } from "@/db/team";
import { currentPlan } from "@/domain/billing";
import { hasFeature, PLANS, planFor } from "@/domain/plans";
import { requireWorkspace } from "@/lib/workspace";
import { cancelInvite, inviteMember, removeTeamMember, renameWorkspaceAction } from "./actions";

function day(d: Date): string {
  return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
}

export default async function TeamPage(props: PageProps<"/app/team">) {
  const { workspace, billing, role, userId } = await requireWorkspace();
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const plan = currentPlan(billing);
  const allowed = hasFeature(plan, "team");
  const owner = role === "owner";
  const [members, invites] = await Promise.all([listMembers(workspace.id), owner ? listOpenInvites(workspace.id) : []]);
  const seats = PLANS[plan].seats;
  const used = members.length + invites.length;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Account"
        title="Team"
        description="Give the people who help run your shop their own login. Everyone sees the same products, stock and orders."
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}

      {owner ? (
        <Card className="mb-8">
          <form action={renameWorkspaceAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Field label="Workspace name" htmlFor="workspace-name">
                <input
                  id="workspace-name"
                  name="name"
                  required
                  minLength={1}
                  maxLength={80}
                  defaultValue={workspace.name}
                  className={inputClass}
                />
              </Field>
            </div>
            <Button type="submit" tone="secondary">
              Save name
            </Button>
          </form>
        </Card>
      ) : null}

      {!allowed ? (
        <Card className="mb-8">
          <h2 className="text-[17px] font-semibold text-ink">Team logins are on {planFor("team").name}</h2>
          <p className="mt-1 text-ink-2">
            Pro includes {PLANS.pro.seats} logins, so staff or a VA can pack, list and handle returns without sharing
            your password.
          </p>
          {owner ? (
            <ButtonLink href="/app/billing" className="mt-4">
              See plans
            </ButtonLink>
          ) : (
            <p className="mt-4 t-small text-ink-2">
              Ask {(await ownerEmail(workspace.id)) ?? "the workspace owner"} to upgrade.
            </p>
          )}
        </Card>
      ) : null}

      {allowed && owner ? (
        <Card className="mb-8">
          <form action={inviteMember} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Field label="Invite by email" htmlFor="email">
                <input
                  id="email"
                  name="email"
                  type="email"
                  required
                  className={inputClass}
                  placeholder="name@shop.co.uk"
                />
              </Field>
            </div>
            <Button type="submit" disabled={used >= seats}>
              Send invite
            </Button>
          </form>
          <p className="mt-3 t-small text-ink-2">
            {used} of {seats} logins used, including invites waiting to be accepted. Members can do everything except
            billing, the team, connecting, reconnecting or disconnecting marketplaces, pausing sync, AI assistants,
            downloading the data, closing the workspace and the weekly email setting.
          </p>
        </Card>
      ) : null}

      <SectionTitle>Members</SectionTitle>
      <div className="card">
        <ul className="divide-y divide-line">
          {members.map((m) => (
            <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <div className="truncate font-medium text-ink">
                  {m.email ?? "Unknown"}
                  {m.user_id === userId ? <span className="text-ink-2"> (you)</span> : null}
                </div>
                <div className="t-small text-ink-2">Joined {day(m.created_at)}</div>
              </div>
              <div className="flex items-center gap-3">
                <Badge tone={m.role === "owner" ? "orange" : "neutral"} dot={false}>
                  {m.role === "owner" ? "Owner" : "Member"}
                </Badge>
                {owner && m.role !== "owner" ? (
                  <form action={removeTeamMember}>
                    <input type="hidden" name="userId" value={m.user_id} />
                    <Button type="submit" tone="tertiary" size="sm">
                      Remove
                    </Button>
                  </form>
                ) : null}
              </div>
            </li>
          ))}
          {invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <div className="truncate font-medium text-ink">{i.email}</div>
                <div className="t-small text-ink-2">
                  Invited {day(i.created_at)} · link works until {day(i.expires_at)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone="muted" dot={false}>
                  Invited
                </Badge>
                <form action={inviteMember}>
                  <input type="hidden" name="email" value={i.email} />
                  <input type="hidden" name="resend" value="1" />
                  <Button type="submit" tone="tertiary" size="sm">
                    Send again
                  </Button>
                </form>
                <form action={cancelInvite}>
                  <input type="hidden" name="inviteId" value={i.id} />
                  <Button type="submit" tone="tertiary" size="sm">
                    Cancel
                  </Button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
