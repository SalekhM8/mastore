import * as Notifications from "expo-notifications";
import { router, Stack } from "expo-router";
import { type ReactNode, useEffect, useRef } from "react";
import { Platform, View } from "react-native";
import { UnlockProvider, useUnlock } from "../../lib/biometric";
import { LiveProvider } from "../../lib/live";
import { registerThisPhone, urlOf } from "../../lib/notifications";
import { useMe, useSession } from "../../lib/session";
import { colour } from "../../theme/tokens";
import { LockScreen } from "../../ui/LockScreen";

/** Sheets size to what they hold and keep the native grabber and swipe down to close (design: sheets, never pop-ups). */
const SHEET = {
  presentation: "formSheet",
  sheetAllowedDetents: "fitToContents",
  sheetGrabberVisible: true,
  sheetCornerRadius: 20,
  contentStyle: { backgroundColor: colour.page },
} as const;

/**
 * Signed in: the tabs, and the screens that open over them (a product, Removed) with the native back
 * swipe, and the sheets. The lock and live updates cover all of it.
 */
export default function SignedInLayout() {
  useNotificationTaps();
  return (
    <UnlockProvider>
      <Hidden>
        <LiveProvider>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colour.page } }}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="product/[id]" />
            <Stack.Screen name="removed" />
            {/* A new product's questions: no swipe back, so a stray swipe can't throw away what was typed. */}
            <Stack.Screen name="new" options={{ gestureEnabled: false }} />
            <Stack.Screen name="edit/[id]" options={{ gestureEnabled: false }} />
            <Stack.Screen name="scan" />
            <Stack.Screen name="publish-many" />
            <Stack.Screen name="updates" />
            <Stack.Screen name="activity" />
            <Stack.Screen name="returns" />
            <Stack.Screen name="import-check" />
            <Stack.Screen name="shop-settings/[id]" />
            <Stack.Screen name="connected" />
            <Stack.Screen name="team" />
            <Stack.Screen name="account" />
            <Stack.Screen name="help" />
            <Stack.Screen name="notifications" />
            <Stack.Screen name="remove-member/[userId]" options={SHEET} />
            <Stack.Screen name="disconnect/[id]" options={SHEET} />
            {/* Typing a store's address needs room above the keyboard, as own/[id]. */}
            <Stack.Screen name="connect-shop" options={{ ...SHEET, sheetAllowedDetents: [0.75, 1] }} />
            <Stack.Screen
              name="sell/[id]"
              options={{ presentation: "modal", contentStyle: { backgroundColor: colour.page } }}
            />
            <Stack.Screen name="choose" options={{ ...SHEET, sheetAllowedDetents: [0.75, 1] }} />
            <Stack.Screen name="category" options={{ ...SHEET, sheetAllowedDetents: [0.75, 1] }} />
            <Stack.Screen name="filter" options={{ ...SHEET, sheetAllowedDetents: [0.7, 1] }} />
            <Stack.Screen name="stock/[id]" options={SHEET} />
            <Stack.Screen name="end/[id]" options={SHEET} />
            {/* Typing a price and title needs room above the keyboard: fixed heights and a scroll, not fitToContents. */}
            <Stack.Screen name="own/[id]" options={{ ...SHEET, sheetAllowedDetents: [0.75, 1] }} />
            <Stack.Screen name="remove/[id]" options={SHEET} />
          </Stack>
        </LiveProvider>
      </Hidden>
      <LockScreen />
    </UnlockProvider>
  );
}

/** While covered, the app underneath is hidden from screen readers too (Android ignores the cover's modal flag). */
function Hidden({ children }: { children: ReactNode }) {
  const { covered } = useUnlock();
  return (
    <View
      style={{ flex: 1 }}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={covered}
    >
      {children}
    </View>
  );
}

/**
 * Signed in: this phone is (re)registered for notifications if allowed, and a tapped notification
 * opens where it points, also when the tap is what opened the app.
 */
function useNotificationTaps() {
  const me = useMe();
  const { switchWorkspace } = useSession();
  // The latest workspace and switch, read when a tap arrives (the listener is set up once).
  const latest = useRef({ me, switchWorkspace });
  latest.current = { me, switchWorkspace };
  useEffect(() => {
    void registerThisPhone();
    if (Platform.OS === "web") return;
    const open = async (r: Notifications.NotificationResponse | null) => {
      const target = urlOf(r);
      if (!target) return;
      // About another of the seller's workspaces: show that one first, so the product or problem is there.
      const { me: now, switchWorkspace: go } = latest.current;
      if (target.workspaceId && target.workspaceId !== now.workspace.id) {
        if (!now.workspaces.some((w) => w.id === target.workspaceId)) return;
        await go(target.workspaceId);
      }
      router.push(target.url as never);
    };
    // A tap that opened the app, then taps while it is open.
    void Notifications.getLastNotificationResponseAsync().then((r) => {
      void open(r);
      if (r) void Notifications.clearLastNotificationResponseAsync();
    });
    const sub = Notifications.addNotificationResponseReceivedListener((r) => void open(r));
    return () => sub.remove();
  }, []);
}
