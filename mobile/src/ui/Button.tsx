import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from "react-native";
import { colour, radius, shadow, TOUCH } from "../theme/tokens";
import { Text } from "./Text";

type Tone = "primary" | "secondary" | "tertiary" | "danger" | "plain";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  tone?: Tone;
  disabled?: boolean;
  /** Shows progress and blocks a second tap. */
  busy?: boolean;
  icon?: ReactNode;
  accessibilityHint?: string;
}

/**
 * The web's buttons for the thumb. Primary is the one main action on a screen: 52 points tall with a
 * 19-point bold white label, which WCAG counts as large text, so white on the brand orange passes.
 * The gloss fades out above the label, so the label sits on orange-600. Secondary and tertiary use
 * ink labels; danger uses the error tint with a large label; plain is an underlined ink label.
 */
export function Button({ label, onPress, tone = "primary", disabled, busy, icon, accessibilityHint }: ButtonProps) {
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!busy }}
      disabled={inactive}
      onPress={() => {
        if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        onPress();
      }}
      style={({ pressed }) => [
        styles.base,
        tone === "primary" ? styles.primary : null,
        tone === "secondary" ? styles.secondary : null,
        tone === "tertiary" ? styles.tertiary : null,
        tone === "danger" ? styles.danger : null,
        tone === "plain" ? styles.plain : null,
        disabled && tone !== "plain" ? styles.disabled : null,
        pressed && !inactive ? styles.pressed : null,
      ]}
    >
      {tone === "primary" && !disabled ? (
        <LinearGradient
          pointerEvents="none"
          colors={[colour.orange500, colour.orange600]}
          locations={[0, 0.35]}
          style={styles.gloss}
        />
      ) : null}
      {busy ? (
        <ActivityIndicator color={tone === "primary" ? colour.white : colour.ink2} />
      ) : (
        <View style={styles.row}>
          {icon}
          {tone === "primary" ? (
            <Text variant="headline" tone={disabled ? "ink4" : "white"}>
              {label}
            </Text>
          ) : (
            // Danger's red on its tint passes only as large text, so it uses the large bold style.
            <Text
              variant={tone === "danger" ? "headline" : "bodyStrong"}
              tone={disabled ? "ink4" : tone === "danger" ? "badInk" : "ink"}
              style={tone === "plain" ? styles.underline : undefined}
            >
              {label}
            </Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: TOUCH,
    borderRadius: radius.control,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "transparent",
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  primary: { minHeight: 52, backgroundColor: colour.orange600, ...shadow.orangeGlow },
  gloss: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.control,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.35)",
  },
  secondary: { backgroundColor: colour.surface, borderColor: colour.orange300 },
  tertiary: { backgroundColor: colour.surface, borderColor: colour.line },
  danger: { backgroundColor: colour.badTint },
  // A quiet action under the main ones ("Forgot your password?"): no box, still a 44-point target.
  plain: { minHeight: TOUCH, paddingHorizontal: 8, alignSelf: "center" },
  underline: { textDecorationLine: "underline" },
  disabled: { backgroundColor: colour.lineStrong, borderColor: "transparent", shadowOpacity: 0, elevation: 0 },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.92 },
});
