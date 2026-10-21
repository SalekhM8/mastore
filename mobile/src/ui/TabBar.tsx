import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import type { BottomTabBarProps } from "expo-router/tabs";
import type { ComponentType } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { colour, radius, shadow, TOUCH } from "../theme/tokens";
import { IconBox, IconCart, IconDots, IconHome, IconLink, type IconProps } from "./icons";
import { Text } from "./Text";

const BAR_RADIUS = radius.card + 6;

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
 * orange text fails contrast. Labels grow with the system text size only a little, as the system tab
 * bars do: five labels must fit in one row on a 360-point phone.
 */
export function TabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      {/* The shadow sits outside, the clipped glass inside, so the corners stay round on every platform. */}
      <View style={styles.shadow}>
        <View style={styles.bar} accessibilityRole="tablist">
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
                <Text variant="caption" tone={focused ? "ink" : "ink2"} numberOfLines={1} maxFontSizeMultiplier={1.3}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 12 },
  shadow: { borderRadius: BAR_RADIUS, ...shadow.lift },
  bar: {
    flexDirection: "row",
    // Tabs size to their labels and share the spare room, so "Marketplaces" fits on a 360-point phone.
    justifyContent: "space-around",
    borderRadius: BAR_RADIUS,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.6)",
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  tint: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(254,246,233,0.78)" },
  tab: { alignItems: "center", gap: 2, minHeight: TOUCH + 8, minWidth: 56, justifyContent: "center" },
  pill: { width: 52, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  pillOn: { backgroundColor: colour.orange100 },
});
