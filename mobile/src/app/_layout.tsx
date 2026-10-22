import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_700Bold_Italic,
  useFonts,
} from "@expo-google-fonts/plus-jakarta-sans";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SessionProvider, useSession } from "../lib/session";
import { colour } from "../theme/tokens";

SplashScreen.preventAutoHideAsync();

function Routes() {
  const { state } = useSession();
  // The splash stays until the app knows where to go: about one API call after a launch signed in,
  // never more than the session's launch limit.
  const settled = state.status !== "starting";
  useEffect(() => {
    if (settled) SplashScreen.hideAsync();
  }, [settled]);
  const ready = state.status === "ready";
  if (!settled) return null;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colour.page } }}>
      <Stack.Protected guard={state.status === "signedOut"}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={ready && !state.me.locked}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={ready && state.me.locked}>
        <Stack.Screen name="locked" />
      </Stack.Protected>
      <Stack.Protected guard={state.status === "problem"}>
        <Stack.Screen name="problem" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_700Bold_Italic,
  });
  if (!fontsLoaded) return null;
  return (
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaProvider>
        <SessionProvider>
          <StatusBar style="dark" />
          <Routes />
        </SessionProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
