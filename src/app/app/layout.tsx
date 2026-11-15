import { Suspense } from "react";
import { LiveRefresh } from "@/components/app/LiveRefresh";
import { PlanPrompt } from "@/components/app/PlanPrompt";
import { Sidebar } from "@/components/app/Sidebar";
import { Identify } from "@/components/tracking/Identify";
import { billingState } from "@/domain/billing";
import { currentUser } from "@/lib/supabase/server";
import { firstWorkspace, myWorkspaces } from "@/lib/workspace";

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const user = await currentUser();
  const [ws, all] = user ? await Promise.all([firstWorkspace(), myWorkspaces()]) : [null, []];
  return (
    // data-ph-private: nothing written on these screens (buyers, emails, shop names) reaches analytics.
    <div data-ph-private className="flex min-h-screen flex-col bg-page md:flex-row">
      {user ? <Identify userId={user.id} workspaceId={ws?.id ?? null} /> : null}
      <LiveRefresh workspaceId={ws?.id ?? null} />
      <Sidebar email={user?.email ?? null} workspaces={all} currentWorkspaceId={ws?.id ?? null} />
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-10">
          {ws ? (
            // Streams in after the page: a billing nudge never holds the page up.
            <Suspense fallback={null}>
              <PlanPrompt
                workspaceId={ws.id}
                billing={billingState(ws)}
                owner={ws.role === "owner"}
                settings={ws.settings}
              />
            </Suspense>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
