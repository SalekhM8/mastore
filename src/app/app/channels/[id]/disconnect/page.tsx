import Link from "next/link";
import { notFound } from "next/navigation";
import { Button, Card, PageHeader } from "@/components/ui";
import { getChannelAccount } from "@/db/channel-accounts";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { requireWorkspace } from "@/lib/workspace";
import { disconnectAction } from "../../actions";

export default async function DisconnectPage(props: PageProps<"/app/channels/[id]/disconnect">) {
  const { workspace } = await requireWorkspace();
  const { id } = await props.params;
  const row = await getChannelAccount(id);
  if (!row || row.workspace_id !== workspace.id) notFound();
  const label = CHANNEL_LABEL[row.channel];
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader eyebrow={`${label} · ${row.display_name}`} title={`Disconnect ${label}?`} />
      <Card>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-[15px] text-ink-2">
          <li>Your listings stay live on {label}. Nothing is ended or deleted there.</li>
          <li>
            Mastore stops updating them. A sale elsewhere will not lower stock on {label}, and a sale on {label} will
            not lower stock elsewhere.
          </li>
          <li>Mastore forgets its sign-in to this {label} account.</li>
          <li>
            Connect the same account again any time to pick up where you left off, with sync off until you turn it on.
          </li>
        </ul>
        <form action={disconnectAction} className="mt-6 flex flex-wrap items-center gap-3">
          <input type="hidden" name="accountId" value={row.id} />
          <Button type="submit" tone="danger">
            Disconnect {label}
          </Button>
          <Link href="/app/channels" className="t-small font-semibold text-ink-2 hover:underline">
            Keep it connected
          </Link>
        </form>
      </Card>
    </div>
  );
}
