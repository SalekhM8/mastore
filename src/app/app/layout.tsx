import { headers } from "next/headers";
import { Suspense } from "react";
import { LiveRefresh } from "@/components/app/LiveRefresh";
import { PlanPrompt } from "@/components/app/PlanPrompt";
import { Sidebar } from "@/components/app/Sidebar";
import { billingState } from "@/domain/billing";
import { currentUser } from "@/lib/supabase/server";
import { firstWorkspace, myWorkspaces } from "@/lib/workspace";

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const t0 = performance.now(); // PERF-TRACE (temporary)
  const user = await currentUser();
  const t1 = performance.now();
  const [ws, all] = user ? await Promise.all([firstWorkspace(), myWorkspaces()]) : [null, []];
  console.log(
    JSON.stringify({
      perf: "layout",
      rid: (await headers()).get("x-vercel-id") ?? "local",
      claimsMs: Math.round(t1 - t0),
      workspaceMs: Math.round(performance.now() - t1),
    }),
  );
  return (
    <div className="flex min-h-screen flex-col bg-page md:flex-row">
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
