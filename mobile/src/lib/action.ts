import type { ActionResponse } from "@contract/app-v1";
import NetInfo from "@react-native-community/netinfo";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Platform } from "react-native";
import { ApiError, api } from "./api";

/**
 * One change sent to Mastore (set stock, end a listing, …). Busy while it runs, so a second tap does
 * nothing; a success taps the phone (design: haptics on confirmations). Returns what to tell the
 * seller, in the web's words.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  async function run(
    path: string,
    body?: unknown,
  ): Promise<{ ok: true; notice: string } | { ok: false; error: string }> {
    // Offline, nothing is sent or queued: the seller is told why, and tries again once back online.
    const net = await NetInfo.fetch();
    if (net.isConnected === false) {
      return { ok: false, error: "You're offline. Changes can be made once you're back online." };
    }
    setBusy(true);
    try {
      const r = await api<ActionResponse>(path, { method: "POST", body: body ?? {} });
      if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return { ok: true, notice: r.notice };
    } catch (e) {
      if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return {
        ok: false,
        error: e instanceof ApiError ? e.message : "Mastore couldn't do that just now. Please try again in a minute.",
      };
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}
