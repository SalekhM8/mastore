import { router } from "expo-router";
import { Pressable, StyleSheet } from "react-native";
import { colour, TOUCH } from "../theme/tokens";
import { IconChevron } from "./icons";
import { Text } from "./Text";

/**
 * "‹ Products" at the top of a screen opened over the tabs, as the web's back link. The native back
 * swipe and Android's back button do the same. Opened from a link with nothing behind it, it goes to
 * the tab instead.
 */
export function Back({ label, fallback }: { label: string; fallback: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label === "Back" ? "Back" : `Back to ${label}`}
      onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback as never))}
      hitSlop={8}
      style={({ pressed }) => [styles.back, pressed ? styles.pressed : null]}
    >
      <IconChevron dir="left" size={20} color={colour.ink2} />
      <Text variant="bodyStrong" tone="ink2">
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  back: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: TOUCH,
    alignSelf: "flex-start",
    marginLeft: -6,
  },
  pressed: { opacity: 0.6 },
});
