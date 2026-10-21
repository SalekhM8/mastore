import { Tabs } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";
import { UnlockProvider, useUnlock } from "../../lib/biometric";
import { LiveProvider } from "../../lib/live";
import { colour } from "../../theme/tokens";
import { LockScreen } from "../../ui/LockScreen";
import { TabBar } from "../../ui/TabBar";

export default function TabsLayout() {
  return (
    <UnlockProvider>
      <Hidden>
        <LiveProvider>
          <Tabs
            tabBar={(props) => <TabBar {...props} />}
            screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colour.page } }}
          >
            <Tabs.Screen name="index" options={{ title: "Home" }} />
            <Tabs.Screen name="products" options={{ title: "Products" }} />
            <Tabs.Screen name="orders" options={{ title: "Orders" }} />
            <Tabs.Screen name="marketplaces" options={{ title: "Marketplaces" }} />
            <Tabs.Screen name="more" options={{ title: "More" }} />
          </Tabs>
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
