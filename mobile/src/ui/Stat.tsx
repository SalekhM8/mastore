import type { ReactNode } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { colour, radius, shadow, space } from "../theme/tokens";
import { Text } from "./Text";

/**
 * The web's Stat card for the phone: label, orange icon, big number. The whole card is the tap
 * target. Warning and problem numbers take their colour only at this size, where it passes contrast.
 */
export function Stat({
  label,
  value,
  icon,
  tone = "default",
  onPress,
}: {
  label: string;
  /** A count, or money already in words ("£12.50", "unknown"). */
  value: number | string;
  icon?: ReactNode;
  tone?: "default" | "warn" | "bad";
  /** Without it the card is information only (the product page's figures). */
  onPress?: () => void;
}) {
  const width = useStatWidth();
  const body = (
    <>
      <View style={styles.top}>
        <Text variant="small" tone="ink2" style={styles.label}>
          {label}
        </Text>
        {icon}
      </View>
      {/* A long value (money in the thousands, "unknown") steps down a size rather than being cut off. */}
      <Text
        variant={String(value).length > 7 || (typeof value === "string" && !/^£?\d/.test(value)) ? "title" : "stat"}
        tone={tone === "bad" ? "badInk" : tone === "warn" ? "warnInk" : "ink"}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.6}
      >
        {value}
      </Text>
    </>
  );
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={`${label}: ${value}`} style={[styles.card, { width }]}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, { width }, pressed ? styles.pressed : null]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colour.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colour.line,
    padding: space.l,
    gap: space.xs,
    minHeight: 96,
    alignSelf: "stretch",
    justifyContent: "space-between",
    ...shadow.card,
  },
  pressed: { transform: [{ scale: 0.98 }] },
  top: { flexDirection: "row", justifyContent: "space-between", gap: space.s },
  label: { flex: 1 },
});

/** Two cards a row with the screen's 20-point gutters and a 12-point gap, as an even grid like the web's. */
export function useStatWidth(): number {
  const { width } = useWindowDimensions();
  return Math.floor((width - space.xl * 2 - space.m) / 2);
}
