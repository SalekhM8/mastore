import { Text as RNText, type TextProps as RNTextProps, StyleSheet } from "react-native";
import { colour, type LargeStyle, type TypeStyle, type } from "../theme/tokens";

type Ink = "ink" | "ink2" | "ink3" | "ink4" | "okInk" | "badInk" | "white" | "cream";

export type TextProps = Omit<RNTextProps, "style"> & {
  style?: RNTextProps["style"];
} & ({ variant?: Exclude<TypeStyle, LargeStyle>; tone?: Ink } | { variant: LargeStyle; tone?: Ink | "orange" });

/**
 * All text in the app. Follows the system text size up to a limit that keeps layouts intact, and
 * only lets orange colour large styles (design rule: small orange text fails contrast).
 */
export function Text({ variant = "body", tone = "ink", style, ...rest }: TextProps) {
  const t = type[variant];
  const color = tone === "orange" ? colour.orange600 : colour[tone];
  return <RNText maxFontSizeMultiplier={1.6} {...rest} style={[t, { color }, styles.base, style]} />;
}

const styles = StyleSheet.create({ base: { includeFontPadding: false } });
