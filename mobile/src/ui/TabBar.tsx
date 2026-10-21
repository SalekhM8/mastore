import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import type { BottomTabBarProps } from "expo-router/tabs";
import type { ComponentType } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { colour, radius, shadow, TOUCH } from "../theme/tokens";
import { IconBox, IconCart, IconDots, IconHome, IconLink, type IconProps } from "./icons";
import { Text } from "./Text";

const ICONS: Record<string, ComponentType<IconProps>> = {
  index: IconHome,
  products: IconBox,
  orders: IconCart,
  marketplaces: IconLink,
  more: IconDots,
};

/**
 * The floating tab bar: the one place the app uses glass (design system: glass only on the floating
 * layer). Active tab is ink on an orange-100 pill with an orange icon; labels are always ink, as small
 * orange text fails contrast.
 */
export function TabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      <View style={styles.bar}>
        <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} />
        <View style={styles.tint} />
        {state.routes.map((route, index) => {
          const focused = index === state.index;
          const { options } = descriptors[route.key];
          const label = typeof options.title === "string" ? options.title : route.name;
          const Icon = ICONS[route.name] ?? IconDots;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              onPress={() => {
                const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (!focused && !event.defaultPrevented) {
                  if (Platform.OS !== "web") Haptics.selectionAsync();
                  navigateToTab(route.key);
                }
              }}
              onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
              style={styles.tab}
            >
              <View style={[styles.pill, focused ? styles.pillOn : null]}>
                <Icon size={22} color={focused ? colour.orange600 : colour.ink2} />
              </View>
              <Text variant="caption" tone={focused ? "ink" : "ink2"} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 12 },
  bar: {
    flexDirection: "row",
    borderRadius: radius.card + 6,
    overflow: Platform.OS === "android" ? "hidden" : "visible",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.6)",
    paddingVertical: 6,
    ...shadow.lift,
  },
  tint: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(254,246,233,0.78)", borderRadius: radius.card + 6 },
  tab: { flex: 1, alignItems: "center", gap: 2, minHeight: TOUCH + 8, justifyContent: "center" },
  pill: { width: 52, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  pillOn: { backgroundColor: colour.orange100 },
});
