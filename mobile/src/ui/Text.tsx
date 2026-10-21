import { Text as RNText, type TextProps as RNTextProps, StyleSheet } from "react-native";
import { colour, type LargeStyle, type TypeStyle, type } from "../theme/tokens";

type Ink = "ink" | "ink2" | "ink3" | "ink4" | "okInk" | "badInk" | "white" | "cream";

export type TextProps = Omit<RNTextProps, "style"> & {
  style?: RNTextProps["style"];
} & (
    | { variant?: Exclude<TypeStyle, LargeStyle>; tone?: Ink }
    // Orange and the warning ink pass contrast only as large text.
    | { variant: LargeStyle; tone?: Ink | "orange" | "warnInk" }
  );

/**
 * All text in the app. Follows the system text size fully (Dynamic Type, Android font size): screens
 * wrap rather than cap. Only orange on large styles (design rule: small orange text fails contrast).
 */
export function Text({ variant = "body", tone = "ink", style, ...rest }: TextProps) {
  const t = type[variant];
  const color = tone === "orange" ? colour.orange600 : colour[tone];
  return <RNText {...rest} style={[t, { color }, styles.base, style]} />;
}

const styles = StyleSheet.create({ base: { includeFontPadding: false } });
