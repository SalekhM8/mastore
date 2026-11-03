import { cookies } from "next/headers";
import Link from "next/link";
import { AuthShell, authLink } from "@/components/auth/AuthShell";
import { TrackEvent } from "@/components/tracking/Pixels";
import { Button } from "@/components/ui";
import { findPendingConnection } from "@/db/channel-accounts";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { canConnect } from "@/lib/launch";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { requireOwner } from "@/lib/workspace";
import { cancelConnection, confirmConnection } from "./actions";

/** Long enough for work started after the response (an import, sends to marketplaces) to finish. */
export const maxDuration = 300;

export const metadata = { title: "Connect your shop" };

/**
 * The one step between an app-store install and a connected shop: the seller sees which shop and
 * which workspace, and confirms. Stops anyone connecting a shop to someone else's workspace by link.
 */
export default async function ConfirmConnectionPage(props: PageProps<"/connect/confirm">) {
  const { workspace, billing } = await requireOwner();
  const sp = await props.searchParams;
  const token = (await cookies()).get(PENDING_CONNECT_COOKIE)?.value;
  const pending = token ? await findPendingConnection(token) : null;
  if (!pending) {
    // Only TikTok Shop connects from an app store. While TikTok can't be connected from Marketplaces,
    // the way back is the app store itself.
    const fromMarketplaces = canConnect("tiktok", billing.exempt);
    return (
      <AuthShell title="That connection has expired">
        <p className="mt-4 text-ink-2">
          Connections started from a marketplace's app store wait for an hour.{" "}
          {fromMarketplaces
            ? "Connect TikTok Shop again from Marketplaces; it takes a minute."
            : "Install Mastore again from the TikTok Shop app store; it takes a minute."}
        </p>
        <Link href="/app/channels" className={`${authLink} mt-6 inline-block`}>
          Go to Marketplaces
        </Link>
      </AuthShell>
    );
  }
  const label = CHANNEL_LABEL[pending.channel];
  return (
    <AuthShell title={`Connect ${label}`}>
      {sp.welcome === "1" ? <TrackEvent name="signup" /> : null}
      <p className="mt-4 text-ink-2">
        Connect your {label}
        {label.endsWith("Shop") ? "" : " shop"} <span className="font-semibold text-ink">{pending.displayName}</span> to
        your Mastore workspace <span className="font-semibold text-ink">{workspace.name}</span>?
      </p>
      <p className="mt-3 t-small text-ink-2">
        Mastore imports your listings and asks you to check any that look like the same item as one you already have
        before it keeps them in sync.
      </p>
      <form action={confirmConnection} className="mt-6">
        <Button type="submit" className="w-full" pending="Connecting…">
          Connect {label}
        </Button>
      </form>
      <form action={cancelConnection} className="mt-3">
        <Button type="submit" tone="tertiary" className="w-full">
          Not now
        </Button>
      </form>
    </AuthShell>
  );
}
