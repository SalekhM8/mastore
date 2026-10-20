"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

/**
 * Keeps every app page current without reloading. Subscribes to Supabase Realtime for this
 * workspace's stock, listings and activity, and re-renders the page the moment a row changes.
 * RLS applies to the subscription, so a seller only hears about their own workspace.
 *
 * Fallback: browsers pause background tabs (Safari closes their live connection), so whatever changed
 * meanwhile is never announced. Returning to the tab, the connection coming back, and the network
 * coming back each refresh the page; the slow /api/live probe catches anything else.
 */
export function LiveRefresh({ workspaceId }: { workspaceId: string | null }) {
  const router = useRouter();
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    const refresh = () => {
      if (pending.current) clearTimeout(pending.current);
      // Several rows change together on a sale (stock, listings, activity): one refresh for all.
      pending.current = setTimeout(() => router.refresh(), 150);
    };
    const supabase = supabaseBrowser();
    const filter = `workspace_id=eq.${workspaceId}`;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let stopped = false;
    let joined = false;
    // The live connection must carry the seller's login: without it Supabase subscribes as an anonymous
    // visitor, RLS shows it nothing, and it rejects the workspace filter. Attach the token first, and
    // again whenever it refreshes.
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.access_token) void supabase.realtime.setAuth(session.access_token);
    });
    void (async () => {
      const { data } = await supabase.auth.getSession();
      if (stopped || !data.session) return;
      await supabase.realtime.setAuth(data.session.access_token);
      if (stopped) return;
      channel = supabase
        .channel(`ws-${workspaceId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "sku_stock", filter }, refresh)
        .on("postgres_changes", { event: "*", schema: "public", table: "channel_listings", filter }, refresh)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "activity_log", filter }, refresh)
        .on("postgres_changes", { event: "*", schema: "public", table: "return_requests", filter }, refresh)
        .subscribe((status) => {
          // Joined again after a drop: changes made while it was down were never sent.
          if (status === "SUBSCRIBED" && joined) refresh();
          if (status === "SUBSCRIBED") joined = true;
        });
    })();

    async function probe() {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        if (!res.ok) return;
        const { marker } = (await res.json()) as { marker: string };
        if (last.current !== null && marker !== last.current) refresh();
        last.current = marker;
      } catch {
        // offline; next tick
      }
    }
    probe();
    const slow = setInterval(probe, 30_000);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      void probe();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(slow);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", onVisible);
      if (pending.current) clearTimeout(pending.current);
      stopped = true;
      auth.subscription.unsubscribe();
      if (channel) supabase.removeChannel(channel);
    };
  }, [workspaceId, router]);
  return null;
}
