import type { StatusTone } from "@contract/app-v1";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import { colour, font, radius } from "../theme/tokens";
import { Text } from "./Text";

/**
 * The web's status pills: tinted fill, coloured dot, text. Small orange or amber text fails contrast
 * (decision 4), so on those tints the dot carries the colour and the text stays ink.
 */
const TONE: Record<StatusTone, { bg: string; dot: string; ink: "ink" | "ink2" | "ink3" | "okInk" | "badInk" }> = {
  neutral: { bg: colour.sunk, dot: colour.mutedDot, ink: "ink2" },
  muted: { bg: colour.sunk, dot: colour.ink4, ink: "ink3" },
  ok: { bg: colour.okTint, dot: colour.ok, ink: "okInk" },
  warn: { bg: colour.warnTint, dot: colour.warn, ink: "ink" },
  bad: { bg: colour.badTint, dot: colour.bad, ink: "badInk" },
  orange: { bg: colour.orange100, dot: colour.orange600, ink: "ink" },
};

export function Badge({ label, tone }: { label: string; tone: StatusTone }) {
  const t = TONE[tone];
  return (
    <View style={[styles.badge, { backgroundColor: t.bg }]}>
      <View style={[styles.dot, { backgroundColor: t.dot }]} />
      <Text variant="smallStrong" tone={t.ink}>
        {label}
      </Text>
    </View>
  );
}

/** Each marketplace's mark, as the web draws it (the marketplaces' own colours, not the app's). */
function Glyph({ channel }: { channel: string }) {
  const g = (text: string, color: string, serif = false) => (
    <RNText style={[styles.glyph, { color }, serif ? styles.serif : null]}>{text}</RNText>
  );
  switch (channel) {
    case "ebay":
      return (
        <RNText style={[styles.glyph, styles.ebay]} numberOfLines={1}>
          <RNText style={{ color: "#E53238" }}>e</RNText>
          <RNText style={{ color: "#0064D2" }}>b</RNText>
          <RNText style={{ color: "#F5AF02" }}>a</RNText>
          <RNText style={{ color: "#86B817" }}>y</RNText>
        </RNText>
      );
    case "amazon":
      return g("a", colour.ink);
    case "tiktok":
      return g("♪", colour.ink);
    case "etsy":
      return g("E", "#F1641E", true);
    case "depop":
      return g("d", "#FF2300");
    case "onbuy":
      return g("O", colour.ink);
    // A seller's own website: plain ink letters, as the web draws them (no platform logos).
    case "storefront":
      return <RNText style={[styles.glyph, styles.tight, { color: colour.ink }]}>W</RNText>;
    case "shopify":
      return g("S", colour.ink);
    case "woocommerce":
      return <RNText style={[styles.glyph, styles.tighter, { color: colour.ink }]}>WC</RNText>;
    default:
      return g(channel.slice(0, 1).toUpperCase(), colour.ink);
  }
}

/** The labelled chip: mark and name ("Listed on"). */
export function ChannelChip({ channel, name }: { channel: string; name: string }) {
  return (
    <View style={styles.chip} accessible accessibilityLabel={name}>
      <Glyph channel={channel} />
      <Text variant="smallStrong">{name}</Text>
    </View>
  );
}

const DOT = { ok: colour.ok, bad: colour.bad, warn: colour.warn, muted: colour.ink4 } as const;

/** The Products list's square: the mark with a status dot. The label says it for screen readers. */
export function ChannelSquare({ channel, dot }: { channel: string; dot: keyof typeof DOT }) {
  return (
    <View style={styles.square}>
      <Glyph channel={channel} />
      <View style={[styles.squareDot, { backgroundColor: DOT[dot] }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    borderRadius: radius.tag,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    borderRadius: radius.tag,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.surface,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  glyph: { fontFamily: font.bold, fontSize: 14, lineHeight: 18 },
  ebay: { fontSize: 12, letterSpacing: -0.9 },
  // The web's tracking-[-0.04em] and [-0.06em] at 14px.
  tight: { letterSpacing: -0.6 },
  tighter: { fontSize: 13, letterSpacing: -0.8 },
  serif: { fontFamily: Platform.select({ ios: "Georgia", default: "serif" }) },
  square: {
    width: 34,
    height: 34,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: colour.line,
    backgroundColor: colour.sunk,
    alignItems: "center",
    justifyContent: "center",
  },
  squareDot: {
    position: "absolute",
    right: -3,
    bottom: -3,
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colour.surface,
  },
});
