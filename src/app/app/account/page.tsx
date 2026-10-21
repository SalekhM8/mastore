import Link from "next/link";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, Card, Field, inputClass, Notice, PageHeader, SectionTitle } from "@/components/ui";
import { getWorkspaceBilling } from "@/db/billing";
import { ownerEmail } from "@/db/team";
import { CLOSURE_DAYS, closureDeletesAt, closureRequestedAt } from "@/domain/account";
import { ukDate } from "@/domain/billing";
import { requireWorkspace } from "@/lib/workspace";
import { cancelClosureAction, leaveWorkspaceAction, requestClosureAction, setWeeklyEmailAction } from "./actions";

const EXPORTS = [
  { file: "products", label: "Products", hint: "One row per SKU: title, SKU, barcode, price, cost and stock." },
  { file: "listings", label: "Listings", hint: "Every listing on each marketplace, with its SKU, price and quantity." },
  { file: "sales", label: "Sales", hint: "Every item sold in the last 12 months, by marketplace and order." },
] as const;

/**
 * Account: the signed-in person's login, the weekly email, the data export and closing the
 * workspace (owners), or leaving it (members). Open while the app is locked, so a seller who is
 * leaving can still take their data and close.
 */
export default async function AccountPage(props: PageProps<"/app/account">) {
  const { workspace, role, email } = await requireWorkspace({ gate: false });
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const owner = role === "owner";
  const settings = (await getWorkspaceBilling(workspace.id))?.settings ?? {};
  const weeklyOn = settings.weekly_email !== false;
  const requested = closureRequestedAt(settings);
  const closesOn = requested ? ukDate(closureDeletesAt(requested)) : null;
  const askOwner = owner ? null : await ownerEmail(workspace.id);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Account"
        title="Account"
        description={`Signed in as ${email ?? "you"}, in ${workspace.name}.`}
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {closesOn ? (
        <Notice kind="error">
          {workspace.name} closes on {closesOn}. Until then everything works as normal
          {owner ? ", and you can cancel the closure below." : "."}
        </Notice>
      ) : null}

      <Card>
        <h2 className="text-[17px] font-semibold text-ink">Password</h2>
        <p className="mt-1 text-ink-2">Set a password to sign in without waiting for an email link.</p>
        <Link
          href="/account/password"
          className="mt-3 inline-block t-small font-semibold text-orange-600 hover:underline"
        >
          Set or change your password
        </Link>
      </Card>

      {owner ? (
        <>
          <div id="emails" className="card mt-8 flex flex-wrap items-center justify-between gap-4 p-6">
            <div>
              <h2 className="text-[17px] font-semibold text-ink">Weekly sales email</h2>
              <p className="mt-1 text-ink-2">
                Every Monday at 8am: last week's sales, best marketplace, oversells prevented and anything running low.
              </p>
            </div>
            <form action={setWeeklyEmailAction}>
              <input type="hidden" name="on" value={weeklyOn ? "0" : "1"} />
              <Button type="submit" tone="secondary" size="sm">
                {weeklyOn ? "Turn off" : "Turn on"}
              </Button>
            </form>
          </div>

          <div className="mt-10">
            <SectionTitle>Download your data</SectionTitle>
          </div>
          <Card>
            <p className="text-ink-2">
              Spreadsheet files (CSV) of what Mastore holds for {workspace.name}. No buyer names or addresses are
              included.
            </p>
            <ul className="mt-4 flex flex-col gap-3">
              {EXPORTS.map((x) => (
                <li key={x.file} className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-ink">{x.label}</div>
                    <div className="t-small text-ink-2">{x.hint}</div>
                  </div>
                  <a
                    href={`/app/account/export?file=${x.file}`}
                    download
                    className="t-small font-semibold text-orange-600 hover:underline"
                  >
                    Download {x.label.toLowerCase()}
                  </a>
                </li>
              ))}
            </ul>
          </Card>

          <div id="close" className="mt-10">
            <SectionTitle>Close this workspace</SectionTitle>
          </div>
          <Card>
            {requested ? (
              <>
                <p className="text-ink-2">
                  You asked to close {workspace.name}. On {closesOn} Mastore disconnects your marketplaces, deletes the
                  access they gave it and closes the workspace for everyone in it. Your subscription will not renew.
                </p>
                <form action={cancelClosureAction} className="mt-4">
                  <Button type="submit" tone="primary" size="sm">
                    Cancel the closure
                  </Button>
                </form>
              </>
            ) : (
              <>
                <p className="text-ink-2">
                  Your subscription stops renewing straight away. {CLOSURE_DAYS} days later Mastore disconnects your
                  marketplaces, deletes the access they gave it and closes the workspace for everyone in it. You can
                  cancel any time before then. Your listings on the marketplaces stay exactly as they are.
                </p>
                <p className="mt-2 text-ink-2">Download your data first if you want a copy.</p>
                <form action={requestClosureAction} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <Field label={`Type ${workspace.name} to confirm`} htmlFor="confirm">
                      <input id="confirm" name="confirm" required autoComplete="off" className={inputClass} />
                    </Field>
                  </div>
                  <Button type="submit" tone="danger">
                    Close workspace
                  </Button>
                </form>
              </>
            )}
          </Card>
        </>
      ) : (
        <>
          <div className="mt-10">
            <SectionTitle>Leave this workspace</SectionTitle>
          </div>
          <Card>
            <p className="text-ink-2">
              Your login to {workspace.name} ends at once, including any AI assistant you use with it. To come back, ask{" "}
              {askOwner ?? "the workspace owner"} to invite you again.
            </p>
            <form action={leaveWorkspaceAction} className="mt-4">
              <Button type="submit" tone="danger" size="sm">
                Leave {workspace.name}
              </Button>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}
