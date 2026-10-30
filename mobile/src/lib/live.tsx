import NetInfo from "@react-native-community/netinfo";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useMe } from "./session";
import { supabase } from "./supabase";

/**
 * Keeps every screen current, as the web's LiveRefresh does: Supabase Realtime for this workspace's
 * stock, listings, activity and returns. RLS applies to the subscription, so a seller only hears
 * about their own workspace. Screens read `version` and reload when it moves.
 *
 * What changed while the app was in the background is never announced, so coming back to the front
 * and the connection rejoining both count as a change too.
 */
const Ctx = createContext(0);

/** Each mount gets its own channel: Supabase hands back a channel still leaving under the same name, and it never hears again. */
let mounts = 0;

export function LiveProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  const [version, setVersion] = useState(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const bump = () => {
      if (pending.current) clearTimeout(pending.current);
      // A sale changes stock, listings and activity together: one reload for all.
      pending.current = setTimeout(() => setVersion((v) => v + 1), 150);
    };
    const filter = `workspace_id=eq.${me.workspace.id}`;
    let channel: RealtimeChannel | null = null;
    let stopped = false;
    let joined = false;
    const { data: auth } = supabase.auth.onAuthStateChange((_e, s) => {
      if (s?.access_token) void supabase.realtime.setAuth(s.access_token);
    });
    void (async () => {
      const { data } = await supabase.auth.getSession();
      if (stopped || !data.session) return;
      // Without the seller's token Supabase subscribes anonymously and RLS shows it nothing.
      await supabase.realtime.setAuth(data.session.access_token);
      if (stopped) return;
      channel = supabase
        .channel(`app-ws-${me.workspace.id}-${++mounts}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "sku_stock", filter }, bump)
        .on("postgres_changes", { event: "*", schema: "public", table: "channel_listings", filter }, bump)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "activity_log", filter }, bump)
        .on("postgres_changes", { event: "*", schema: "public", table: "return_requests", filter }, bump)
        .subscribe((status) => {
          if (status === "SUBSCRIBED" && joined) bump();
          if (status === "SUBSCRIBED") joined = true;
        });
    })();
    const app = AppState.addEventListener("change", (s) => {
      if (s === "active") bump();
    });
    // Back online after being offline: every screen showing the phone's copy loads the real data.
    let wasOffline = false;
    const net = NetInfo.addEventListener((n) => {
      if (n.isConnected === false) wasOffline = true;
      else if (n.isConnected && wasOffline) {
        wasOffline = false;
        bump();
      }
    });
    return () => {
      stopped = true;
      auth.subscription.unsubscribe();
      app.remove();
      net();
      if (pending.current) clearTimeout(pending.current);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [me.workspace.id]);

  return <Ctx.Provider value={version}>{children}</Ctx.Provider>;
}

export function useLiveVersion(): number {
  return useContext(Ctx);
}
