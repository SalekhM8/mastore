import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { api } from "./api";

/**
 * Push notifications (docs/mobile-app.md section 2). The seller turns them on from Home's offer or
 * More › Notifications; the phone's own permission is asked only then. The phone's token is sent to
 * Mastore for the workspace shown, and forgotten at sign-out. Which kinds come, and quiet hours, are
 * the seller's settings on the server.
 */

const TOKEN_KEY = "mastore.pushToken";
const ASKED_KEY = "mastore.pushAsked";
/** The seller chose notifications on this phone: only then is it registered. */
const OPTED_KEY = "mastore.pushOptedIn";

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("default", {
    name: "Mastore",
    importance: Notifications.AndroidImportance.HIGH,
  });
}

// A notification arriving while the app is open still shows, as a banner.
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

export type PushState = "unsupported" | "off" | "denied" | "on";

/** Whether this phone can and does get Mastore's notifications. */
export async function pushState(): Promise<PushState> {
  if (Platform.OS === "web" || !Device.isDevice || !projectId()) return "unsupported";
  const p = await Notifications.getPermissionsAsync();
  // Allowed by the phone and chosen by the seller (older Android allows without asking).
  if (p.granted) return (await SecureStore.getItemAsync(OPTED_KEY)) === "1" ? "on" : "off";
  return p.canAskAgain ? "off" : "denied";
}

function projectId(): string | null {
  const id =
    (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ??
    Constants.easConfig?.projectId;
  return typeof id === "string" && id ? id : null;
}

/**
 * Ask the phone (only when the seller chose to), then tell Mastore this phone's token for the
 * workspace shown. Returns the state afterwards.
 */
export async function turnOnPush(): Promise<PushState> {
  await SecureStore.setItemAsync(ASKED_KEY, "1");
  const state = await pushState();
  if (state === "unsupported" || state === "denied") return state;
  // Android 13+ shows the permission prompt only once a channel exists.
  await ensureChannel();
  const p = state === "on" ? { granted: true } : await Notifications.requestPermissionsAsync();
  if (!p.granted) return "denied";
  await SecureStore.setItemAsync(OPTED_KEY, "1");
  await registerThisPhone();
  return "on";
}

/** On every launch and workspace switch while allowed: the server learns (again) where to send. */
export async function registerThisPhone(): Promise<void> {
  const id = projectId();
  if (Platform.OS === "web" || !Device.isDevice || !id) return;
  // Only once the seller chose notifications (older Android grants permission without asking).
  if ((await SecureStore.getItemAsync(OPTED_KEY)) !== "1") return;
  const p = await Notifications.getPermissionsAsync();
  if (!p.granted) return;
  await ensureChannel();
  try {
    const token = (await Notifications.getExpoPushTokenAsync({ projectId: id })).data;
    await SecureStore.setItemAsync(TOKEN_KEY, token);
    await api("devices", { method: "POST", body: { token, platform: Platform.OS === "ios" ? "ios" : "android" } });
  } catch {
    // Offline or the push service is down: the next launch tries again.
  }
}

/** Signing out: this phone stops getting the user's notifications. Best effort; never blocks signing out. */
export async function forgetThisPhone(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    if (token) await api("devices/remove", { method: "POST", body: { token } });
  } catch {
    // Offline: the server forgets it when the push service next says the token is gone.
  } finally {
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined);
    // The next person to sign in on this phone chooses for themselves.
    await SecureStore.deleteItemAsync(OPTED_KEY).catch(() => undefined);
    await SecureStore.deleteItemAsync(ASKED_KEY).catch(() => undefined);
  }
}

/** Whether Home has offered notifications already (asked once, as the Face ID lock). */
export async function pushOffered(): Promise<boolean> {
  if (Platform.OS === "web") return true;
  return (await SecureStore.getItemAsync(ASKED_KEY)) === "1";
}

export async function dismissPushOffer(): Promise<void> {
  await SecureStore.setItemAsync(ASKED_KEY, "1");
}

/** Where a tapped notification opens (only the app's own paths), and the workspace it is about. */
export function urlOf(
  response: Notifications.NotificationResponse | null | undefined,
): { url: string; workspaceId: string | null } | null {
  const data = response?.notification.request.content.data as { url?: unknown; workspaceId?: unknown } | undefined;
  const url = data?.url;
  if (typeof url !== "string" || !/^\/[A-Za-z0-9/_-]*$/.test(url)) return null;
  return { url, workspaceId: typeof data?.workspaceId === "string" ? data.workspaceId : null };
}
