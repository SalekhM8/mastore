import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  type DimensionValue,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colour, radius, shadow, space, TOUCH, type } from "../theme/tokens";
import { IconAlert, IconCheck } from "./icons";
import { Text } from "./Text";

/** A scrolling screen on the page colour, inside the safe area, with the 20-point gutter. */
export function Screen({
  children,
  tabBar = false,
  refreshing,
  onRefresh,
}: {
  children: ReactNode;
  tabBar?: boolean;
  /** Pull to refresh, when the screen has data to reload. */
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={styles.screen}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={!!refreshing}
            onRefresh={onRefresh}
            tintColor={colour.orange600}
            colors={[colour.orange600]}
            progressViewOffset={insets.top}
          />
        ) : undefined
      }
      contentContainerStyle={{
        paddingTop: insets.top + space.l,
        // Room for the floating tab bar, so the last row is never under it.
        paddingBottom: insets.bottom + (tabBar ? 96 : space.xxl),
        paddingHorizontal: space.xl,
        gap: space.l,
      }}
      keyboardShouldPersistTaps="handled"
      // The keyboard never hides the field or button in use: the screen scrolls clear of it, and a
      // drag down puts it away.
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
    >
      {children}
    </ScrollView>
  );
}

/** Solid surface for data, as on the web. */
export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Field({
  label,
  error,
  ref,
  ...input
}: TextInputProps & { label: string; error?: string | null; ref?: Ref<TextInputInstance> }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text variant="smallStrong" tone="ink2">
        {label}
      </Text>
      <TextInput
        ref={ref}
        placeholderTextColor={colour.ink3}
        accessibilityLabel={label}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[styles.input, focused ? styles.inputFocused : null, error ? styles.inputError : null, input.style]}
      />
      {error ? (
        <Text variant="small" tone="badInk" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** A plain message above content. Errors are announced to screen readers. */
export function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "ok" | "error" }) {
  const bg = kind === "error" ? colour.badTint : kind === "ok" ? colour.okTint : colour.sunk;
  return (
    <View
      style={[styles.notice, { backgroundColor: bg }]}
      accessibilityRole={kind === "error" ? "alert" : undefined}
      accessibilityLiveRegion="polite"
    >
      {kind === "error" ? <IconAlert size={20} color={colour.badInk} /> : null}
      {kind === "ok" ? <IconCheck size={20} color={colour.okInk} /> : null}
      <Text variant="small" tone={kind === "error" ? "ink" : "ink2"} style={styles.noticeText}>
        {children}
      </Text>
    </View>
  );
}

/** The shape of what is loading. Pulses unless the phone asks for reduced motion. */
export function Skeleton({
  width = "100%",
  height = 16,
  r = radius.field,
}: {
  width?: DimensionValue;
  height?: number;
  r?: number;
}) {
  const pulse = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce) return;
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
        ]),
      );
      loop.start();
    });
    return () => loop?.stop();
  }, [pulse]);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width, height, borderRadius: r, backgroundColor: colour.line, opacity: pulse }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colour.page },
  card: {
    backgroundColor: colour.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colour.line,
    padding: space.l,
    gap: space.m,
    ...shadow.card,
  },
  field: { gap: 6 },
  input: {
    ...type.body,
    minHeight: TOUCH,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 14,
    color: colour.ink,
  },
  inputFocused: { borderColor: colour.orange600, borderWidth: 2, paddingHorizontal: 13 },
  inputError: { borderColor: colour.bad },
  notice: {
    flexDirection: "row",
    gap: space.s,
    alignItems: "flex-start",
    borderRadius: radius.field,
    padding: space.m,
  },
  noticeText: { flex: 1 },
});
