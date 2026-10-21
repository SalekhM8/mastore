/**
 * The web's design system (docs/design/mastore-design-system.md), as values for the phone. Only these
 * colours exist. Change the doc and the web's globals.css together with this file.
 */
export const colour = {
  orange600: "#FF5B32",
  orange500: "#FE734E",
  orange400: "#FD9A79",
  orange300: "#FDB69A",
  orange200: "#FDD1BB",
  orange100: "#FEE3D0",
  cream: "#FFF2CF",
  page: "#FCF1DE",
  surface: "#FEF6E9",
  sunk: "#FAF3E7",
  line: "#E8E1D3",
  lineStrong: "#D9D1C4",
  ink: "#1A1A1A",
  ink2: "#4B4642",
  ink3: "#88847A",
  ink4: "#BAB3A4",
  ok: "#0A802C",
  okInk: "#0F5128",
  okTint: "#EDF3E0",
  warn: "#F05C10",
  warnInk: "#FC360C",
  warnTint: "#FAEBD5",
  bad: "#FD0E0B",
  badInk: "#F50A07",
  badTint: "#FEE1D4",
  mutedDot: "#9E958D",
  white: "#FFFFFF",
} as const;

export const font = {
  regular: "PlusJakartaSans_400Regular",
  medium: "PlusJakartaSans_500Medium",
  semibold: "PlusJakartaSans_600SemiBold",
  bold: "PlusJakartaSans_700Bold",
  boldItalic: "PlusJakartaSans_700Bold_Italic",
} as const;

/**
 * Type styles. Sizes are points. Tracking is the web's em values times the size.
 *
 * Contrast rule (founder decision 4, 21 Oct 2026): orange text only where WCAG counts it as large,
 * 24 pt and up, or 19 pt and up in bold (LARGE_STYLES). Text refuses orange on any other.
 */
export const type = {
  largeTitle: { fontFamily: font.medium, fontSize: 30, lineHeight: 36, letterSpacing: -0.6 },
  title: { fontFamily: font.medium, fontSize: 24, lineHeight: 30, letterSpacing: -0.36 },
  headline: { fontFamily: font.bold, fontSize: 19, lineHeight: 24, letterSpacing: -0.2 },
  /** The web Stat's number: 32 / 40 semibold. */
  stat: {
    fontFamily: font.semibold,
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -0.64,
    fontVariant: ["tabular-nums"] as const,
  },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, letterSpacing: -0.18 },
  bodyStrong: { fontFamily: font.semibold, fontSize: 16, lineHeight: 24, letterSpacing: -0.18 },
  small: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, letterSpacing: -0.08 },
  smallStrong: { fontFamily: font.semibold, fontSize: 14, lineHeight: 20, letterSpacing: -0.08 },
  caption: { fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0 },
} as const;

export type TypeStyle = keyof typeof type;

/** The styles WCAG counts as large text (24 pt and up, or 19 pt and up in bold): the only ones orange may colour. */
export const LARGE_STYLES = ["largeTitle", "title", "headline", "stat"] as const;
export type LargeStyle = (typeof LARGE_STYLES)[number];

/** Radii from the board, and the concentric rule: inside a container of radius R at padding p, R − p, at least 8. */
export const radius = { card: 20, frame: 16, control: 14, field: 12, tag: 10, chip: 9 } as const;

export function concentric(outer: number, padding: number): number {
  return Math.max(8, outer - padding);
}

/** 4-point spacing. Screens use a 20-point side gutter. */
export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

/** Apple's and Google's minimum touch target. */
export const TOUCH = 44;

export const motion = { duration: 200 } as const;

/** The web's card shadow, as close as React Native's shadow props allow. */
export const shadow = {
  card: {
    shadowColor: colour.ink,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 2,
  },
  lift: {
    shadowColor: colour.ink,
    shadowOpacity: 0.16,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  orangeGlow: {
    shadowColor: colour.orange600,
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
} as const;
